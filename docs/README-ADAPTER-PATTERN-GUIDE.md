# Engagement Adapter Pattern Guide

> How the adapter pattern is used for analytics event tracking (Einstein, Active Data, Data 360).

## Overview

The **adapter pattern** decouples analytics components from vendor-specific event APIs. Components call a generic interface; the adapter translates those calls into the vendor's API.

Three adapters ship out of the box:

| Adapter | Purpose | Config key |
|---------|---------|------------|
| **Einstein** | Analytics event tracking (viewProduct, addToCart, etc.) | `engagement.adapters.einstein` |
| **Active Data** | Analytics event tracking (dwac beacon) | `engagement.adapters.activeData` |
| **Data 360** | Salesforce Data 360 page, product-view, and impression interactions | `engagement.adapters.data360` |

All three implement the `EngagementAdapter` interface and are registered in a shared store.

### Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     Component Layer                          │
│  (PageViewTracker, AddToCartButton, etc.)                   │
└──────────────────────────┬──────────────────────────────────┘
                           │ sendEvent(event)
                           ↓
┌─────────────────────────────────────────────────────────────┐
│                     Adapter Store                            │
│  Map<string, EngagementAdapter>                             │
│  + ensureAdaptersInitialized() (lazy, idempotent)           │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           ↓
┌─────────────────────────────────────────────────────────────┐
│              Vendor Implementations                          │
│  createEinsteinAdapter → POST to api.cquotient.com          │
│  createActiveDataAdapter → pixel/beacon requests            │
│  createData360Adapter → SDK keepalive fetch to               │
│    {tenantId}.c360a.salesforce.com                          │
└─────────────────────────────────────────────────────────────┘
```

### File Structure

```
src/lib/adapters/
├── index.ts                        # Re-exports store, types, utils
└── engagement/
    ├── types.ts                    # EngagementAdapter interface, EngagementAdapterConfig
    ├── store.ts                    # addAdapter, getAdapter, getAllAdapters, removeAdapter
    ├── einstein.ts                 # createEinsteinAdapter factory (analytics events only)
    ├── active-data.ts              # createActiveDataAdapter factory
    ├── data360.ts                  # createData360Adapter factory
    ├── register.ts                 # initializeEngagementAdapters (reads config, creates + registers)
    ├── initialize.ts               # ensureAdaptersInitialized (idempotent, lazy-loads register.ts)
    ├── einstein-config.ts          # validateEinsteinConfig helper
    ├── data360-config.ts           # Data360Config type + validateData360Config helper
    └── utils.ts                    # hasConsent helper
```

### Adapter Interface

```typescript
// src/lib/adapters/engagement/types.ts
export interface EngagementAdapter extends EventAdapter {
    name: string;
    sendEvent?: (event: AnalyticsEvent, siteInfo?: EventSiteInfo, consentPreferences?: ConsentPreferences) => Promise<unknown>;
    send?: (url: string, options?: RequestInit) => Promise<Response>;
}
```

### Consent changes

Adapters can optionally implement `onConsentChange`, inherited from the runtime `EventAdapter` contract:

```typescript
onConsentChange?: (preferences: ConsentPreferences | undefined) => void | Promise<void>;
```

`EngagementConsentObserver` publishes effective consent independently of event delivery. `undefined` means consent is unknown; `[]` means all tracking was declined. Both prohibit tracking. When consent controls are disabled, the observer uses the configured consent categories through the existing policy. Trusted-agent sessions always publish empty preferences to revoke any previously loaded SDKs.

The observer and adapter store use `getConsentAwareEventMediator` from `@salesforce/storefront-next-runtime/events` to publish consent and synchronize registration. `getEventMediator` retains its original track-only return type; both getters return the same client singleton. When upgrading an existing template, port the observer and registration synchronization to activate these notifications and current-consent filtering.

Consent changes are published after the existing server action and session revalidation update auth state. Optimistic withdrawal before acknowledgment, including handling a failed persistence request, is a separate follow-up.

New or replacement adapters receive the latest published state when registered with `addAdapter`. Existing instances receive subsequent changes, including withdrawal with no event or navigation. Equivalent category sets are deduplicated. Removing an adapter stops future notifications; it does not unload an already loaded vendor SDK.

Record current consent synchronously in the callback and update any already loaded SDK. Do not load an SDK or replay suppressed events from this callback. If SDK loading or other work is asynchronous, check current consent again before granting or sending: a pending load must not restore a withdrawn grant. Callbacks are invoked without waiting for their returned promises, so a pending grant cannot block notification of withdrawal. Callback errors are logged and isolated from other adapters.

Keep per-event `hasConsent` checks. Notifications do not replace event consent filtering or authorize events. Once consent has been published, the mediator also limits event preferences to the currently granted categories, suppressing stale in-flight events after withdrawal. Adapters that only send explicit, consent-gated requests can omit the callback.

### Page views

`PageViewTracker` (`src/analytics/page-view-tracker.tsx`) is the only source of `view_page` events. Adapters map it to their vendor's page view; there is no separate page-view contract.

| Navigation | `view_page` sent |
|---|---|
| Initial load | Once, also under React `StrictMode` |
| Push, query change, hash change, back, forward | Once whenever `path` (pathname + query + hash) differs from the last tracked path. Only that one path is remembered, so A → B → A sends three |
| Re-render, or navigating to the current URL | No, within `pageViewsResetDuration` (default 1.5 s) of the last send |
| Path in `engagement.analytics.pageViewsBlocklist` (site/locale prefix is ignored) | No |
| Consent not granted | No |

`path` is the relative URL. Read `window.location.href` and `document.title` in the adapter when the vendor needs the absolute URL or page title; adapters run client-side after the route renders.

The default blocklist excludes search, category, product, and checkout routes because Einstein and Active Data receive specialized events there (`view_search`, `view_category`, `view_product`; Einstein also `checkout_start`). To send a vendor page view on those routes, derive it in your adapter from the specialized event, as the Data 360 adapter does (`data360.ts`): check `event.path` with `isPageViewBlocked` from `@/lib/url`, so you don't send a second page view if the path is later unblocked. Skip `view_category` events where `isNavigation === false`. Build the page URL from `event.path`, not `window.location` after async work, which can attach the event to a later navigation. `checkout_start` is a start event, not one per step, and carries no `path`: decide whether checkout yields one page view or one per step, and capture `window.location` synchronously when the event arrives. Don't shorten the blocklist for this: Einstein and Active Data would then receive `view_page` in addition to their specialized events.

**GA4 and Google Tag Manager:** To use the adapter as the only source of GA4 page views:

1. Set the Google tag's `send_page_view` parameter to `false`.
2. In the GA4 web data stream, open **Enhanced measurement → Page views** and turn off **Page changes based on browser history events**.
3. Remove any GTM History Change triggers that send `page_view`.
4. Send the adapter's page-view events to GA4, subject to analytics consent.

`send_page_view: false` does not disable enhanced-measurement page views generated by browser history changes. Leaving either that setting or a GTM History Change page-view trigger enabled double-counts SPA navigations. Verify one event per intended navigation in DebugView or GTM Preview, including back/forward, blocked routes, and consent withdrawal.

### Adapter Store

A `Map<string, EngagementAdapter>` with functional accessors:

```typescript
addAdapter('einstein', adapter);           // Register
getAdapter('einstein');                     // Retrieve by name
getAllAdapters();                           // All registered adapters
removeAdapter('einstein');                  // Unregister
```

### Lazy Initialization

Adapter code is dynamically imported to stay out of the initial bundle:

```typescript
// src/lib/adapters/engagement/initialize.ts
export async function ensureAdaptersInitialized(appConfig: AppConfig): Promise<void> {
    if (getAllAdapters().length > 0) return;  // Already done
    const { initializeEngagementAdapters } = await import('./register');
    initializeEngagementAdapters(appConfig);
}
```

The dynamic `import()` means the Einstein/Active Data/Data 360 implementation modules are code-split into a separate chunk.

### Configuration

Adapters are configured in `config.server.ts` under `engagement.adapters`:

```typescript
engagement: {
    adapters: {
        einstein: {
            enabled: true,
            host: 'https://api.cquotient.com',
            einsteinId: '<your-einstein-id>',
            siteId: '<your-site-id>',
            realm: '<realm>',
            isProduction: false,
            consentCategory: 'analytics',
            eventToggles: { view_product: true, cart_item_add: true, ... },
        },
        activeData: {
            enabled: true,
            host: '<host>',
            siteUUID: '<uuid>',
            consentCategory: 'analytics',
            eventToggles: { view_product: true, cart_item_add: true, ... },
        },
        data360: {
            enabled: true,
            appSourceId: '<your-app-source-id>',
            tenantId: '<your-tenant-id>',
            siteId: '<your-site-id>',
            webStoreId: 'sfnext',           // separates Storefront Next traffic from PWA Kit's in a shared DLO
            consentCategory: 'analytics',
            eventToggles: { view_product: true, view_category: true, ... },
        },
    },
},
```

If an adapter's `enabled` flag is `false`, it is not registered.

---

## Testing

### Mocking Adapters in Tests

```typescript
import { addAdapter, removeAdapter } from '@/lib/adapters';

const mockAdapter: EngagementAdapter = {
    name: 'mock-einstein',
    sendEvent: vi.fn().mockResolvedValue(undefined),
};

beforeEach(() => addAdapter('einstein', mockAdapter));
afterEach(() => removeAdapter('einstein'));
```

### Testing Initialization

```typescript
import { resetAdaptersInitialization } from '@/lib/adapters/engagement/initialize';

afterEach(() => resetAdaptersInitialization());  // Clear cached promise for clean state
```

---

## Adding a New Engagement Adapter

1. Create `src/lib/adapters/engagement/your-adapter.ts` with a factory function returning `EngagementAdapter`
2. Register it in `src/lib/adapters/engagement/register.ts` inside `initializeEngagementAdapters()`
3. Add configuration under `engagement.adapters.yourAdapter` in `config.server.ts`

### Consent withdrawal in the current tab

The shared consent provider publishes denial before its server write starts. The mediator continues to narrow event permissions using the latest published consent, including events awaiting adapter initialization. See [Consent Tracking](./README-CONSENT-TRACKING.md#current-tab-consent-state) for persistence confirmation, unknown outcomes, and document lifetime.
