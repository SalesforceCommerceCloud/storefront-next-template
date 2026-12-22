# Cimulate (Commerce Client Messaging)

Integrates the **Commerce Client** messaging widget (powered by Cimulate) as an alternative agent provider to the existing Salesforce Embedded Messaging (MIAW). The widget chunk is deferred via `requestIdleCallback` so it does not block hydration.

## Prerequisites

See [B2C Shopper Agent Setup](https://help.salesforce.com/s/articleView?id=cc.b2c_shopper_agent_setup_intro.htm&type=5) for the full setup overview. In summary:

1. **[Required Licenses for the B2C Shopper Agent](https://help.salesforce.com/s/articleView?id=cc.b2c_shopping_agent_licences.htm&language=en_US&type=5)** — Ensure your org has the required licenses provisioned for the B2C Shopper Agent.
2. **[Enable Agentic Commerce Search for the Shopper Agent](https://help.salesforce.com/s/articleView?id=cc.b2c_agentic_comm_search_enable.htm&language=en_US&type=5)** — Enable Agentic Commerce Search so the Shopper Agent can return relevant product results.
3. **[Create a B2C Shopper Agent Using the Automated Setup](https://help.salesforce.com/s/articleView?id=cc.b2c_shopper_agent_run_auto_setup.htm&type=5)** — Run the automated setup to provision and configure the B2C Shopper Agent on your Salesforce org. This includes setting up the Embedded Service deployment, obtaining the org ID, SCRT2 URL, and ES developer name, which are then supplied via the configuration below.

## Configure (Cimulate) Shopper Agent for Storefront

Set one environment variable with the full config as a JSON string:

**Preferred:** `PUBLIC__app__commerce__shopperAgent` — populates `config.commerce.shopperAgent`.

**Legacy (deprecated):** `PUBLIC__app__cimulateAgent` — kept for backward compatibility. When both are set, `commerce.shopperAgent` wins and `cimulateAgent` is ignored.

Cimulate Agent is an internal name for today's implementation of the Shopper Agent capability. The `shopperAgent` naming and the `provider` field leave room for other agent implementations in the future.

**Value:** Minified JSON object. Required keys: `commerceClientScriptSourceUrl`, `scrt2Url`, `salesforceOrgId`, `esDeveloperName`. The agent is enabled once all four are set. Also set `provider` (currently `"commerce-client"`).

Optional keys: `enabled`, `commerceClientDisplayMode`, `commerceClientPanelWidth`, `commerceClientLogoUrl`, `headerText`, `disclaimerMarkdown` (see [Defaults](#defaults)), `commerceClientMode`, `commerceClientSearchConfig`, `commerceClientTheme`, `routingAttributes`, `isDevelopment`, `disabledPathPatterns` (see [Hiding the agent on specific pages](#hiding-the-agent-on-specific-pages)).

Optional `cc_`-prefixed widget options. The `cc_` prefix is stripped when the config is mapped to the widget's option names.

- **Defaulted when omitted:** `cc_capabilitiesVersion` (`"65"`), `cc_enableDownloadTranscript` (`true`), `cc_enableEscalationToAgent` (`false`), `cc_isOpen` (`false`), `cc_widgetPosition` (`"bottom-right"`), `cc_dialogFullHeight` (`true`).
- **Forwarded only when set** (otherwise the widget's own default applies): `cc_messageAlignment`, `cc_autoScroll`, `cc_openLinksInNewTab`, `cc_showProductDescription`, `cc_showProductCaptions`, `cc_headerConfig`, `cc_suggestionButtonConfig`, `cc_promptsConfig`, `cc_progressStepsLimit`, `cc_locale`, `cc_translations`, `cc_translationOverrides`, and the mutually-exclusive component overrides `cc_overrides` (inline map — wins) / `cc_overridesUrl` (hosted HTTPS script).

### Widget localization

Use Commerce Client widget **1.62.1 or newer** to automatically load the translation catalog for the active storefront locale.

The Shopper Agent automatically uses the active Storefront Next locale. Locale identifiers are normalized from
POSIX form (for example, `fr_FR`) to the BCP-47 form expected by the widget (`fr-FR`). Merchants can customize
this behavior with three optional fields:

- `cc_locale` — Explicit BCP-47 widget locale. When present, it takes precedence over the storefront locale and
  lets the widget fetch its matching catalog from the CDN.
- `cc_translations` — Full or partial translation catalog supplied directly to the widget. When present, the widget
  uses it instead of fetching the locale catalog from the CDN.
- `cc_translationOverrides` — Brand-specific strings layered over the active catalog, whether that catalog came
  from the CDN or `cc_translations`.

```json
{
  "cc_locale": "fr-FR",
  "cc_translationOverrides": {
    "searchBar": {
      "placeholder": "Parlez-nous"
    }
  }
}
```

Leave `cc_translations` and `cc_translationOverrides` unset when they are not needed. The storefront omits unset
catalogs from the widget options so they do not prevent automatic locale loading.

### Example

```json
{
  "provider": "commerce-client",
  "commerceClientScriptSourceUrl": "https://cdn.search.cimulate.ai/copilot-widget/1.62.1/messaging.umd.js",
  "scrt2Url": "https://your-org.salesforce-scrt.com",
  "salesforceOrgId": "00Dxx0000000001",
  "esDeveloperName": "My_Embedded_Service",
  "commerceClientMode": "messaging",
  "cc_widgetPosition": "bottom-right",
  "cc_isOpen": "false",
  "cc_showProductDescription": "true",
  "cc_progressStepsLimit": "4"
}
```

### Defaults

A value set in the env var always wins. When a key is missing or empty, `resolveShopperAgentConfig` uses the default:

| Key | Default when unset |
| --- | --- |
| `enabled` | `true` (`SHOPPER_AGENT_DEFAULTS`). The agent still needs all four required fields. |
| `commerceClientDisplayMode` | `panel` (`SHOPPER_AGENT_DEFAULTS`) |
| `commerceClientPanelWidth` | `420px` (`SHOPPER_AGENT_DEFAULTS`) |
| `commerceClientLogoUrl` | `/images/shopper-agent-logo.svg` (`SHOPPER_AGENT_DEFAULTS`) |
| `headerText` | `shopperAgent.headerText` translation |
| `disclaimerMarkdown` | `shopperAgent.disclaimerMarkdown` translation |

`SHOPPER_AGENT_DEFAULTS` is at the top of `cimulate.utils.ts`; translations are in `src/locales/<locale>/translations.json`. Prefer the translations for labels — an env-var `headerText` or `disclaimerMarkdown` is the same in every locale. A cross-origin logo URL is added to the CSP `img-src` automatically.

### Upgrading

Two changes need no action unless you want the old behavior:

| Change | To keep the old behavior |
| --- | --- |
| The agent turns on once the four required fields are set; `enabled` is no longer required. | Set `"enabled": false` in the JSON, or `PUBLIC__app__commerce__shopperAgent__enabled=false` (`PUBLIC__app__cimulateAgent__enabled=false` for the legacy variable). |
| Unset header text, disclaimer, and logo now use the template defaults (see [Defaults](#defaults)) instead of the widget's built-in ones. | Set `headerText`, `disclaimerMarkdown`, or `commerceClientLogoUrl` in the env var, or edit the translations and `SHOPPER_AGENT_DEFAULTS`. |

### Finding `esDeveloperName`, `scrt2Url`, and `salesforceOrgId`

In your Salesforce org, go to **Setup > Service > Embedded Service > Embedded Service Deployments**, open the deployment for the agent created in [prerequisite 3](#prerequisites), and click **Install Code Snippet**. In the Custom Developer Code Snippet, copy the value of:

- `DeveloperName` → use as `esDeveloperName`
- `Url` → use as `scrt2Url`
- `OrganizationId` → use as `salesforceOrgId`

in the JSON value for `PUBLIC__app__commerce__shopperAgent` (or the legacy `PUBLIC__app__cimulateAgent`).

## Setup env var on Managed Runtime (MRT) and Local

**Managed Runtime (MRT)** — Add an MRT Environment Variable named `PUBLIC__app__commerce__shopperAgent` (preferred) or `PUBLIC__app__cimulateAgent` (legacy). Strip all whitespace from the JSON (minified) and set that as the variable's value. When both are set, `commerce.shopperAgent` wins and `cimulateAgent` is ignored.

**Local development** — In the root directory of the storefront, find the `.env` file. Set `PUBLIC__app__commerce__shopperAgent` (or the legacy `PUBLIC__app__cimulateAgent`) to the minified JSON string.

**Disable** — Set `"enabled": false` in the env var, omit the variable, or leave any required field empty. To make the agent off by default, set `SHOPPER_AGENT_DEFAULTS.enabled` to `false` in code; `"enabled": true` in the env var still turns it on.

## Hiding the agent on specific pages

Add `disabledPathPatterns` to the shopper-agent JSON to hide the widget on selected routes. Each entry is a JavaScript regex. On every navigation the code takes the current URL's path (e.g. `/global/en-GB/category/gift-certificates` — the part after the domain, before the query string) and asks each regex "do you match anywhere in this path?" — if any regex says yes, `<CimulateAgent>` keeps tracking context without rendering the widget on that page, and a CSS rule hides the vendor widget in case its DOM was already injected on a prior navigation. No code change is required to opt pages in or out.

### Example — hide on the Gift Certificates category

```json
{
  "provider": "commerce-client",
  "commerceClientScriptSourceUrl": "https://cdn.search.cimulate.ai/copilot-widget/1.62.1/messaging.umd.js",
  "scrt2Url": "https://your-org.salesforce-scrt.com",
  "salesforceOrgId": "00Dxx0000000001",
  "esDeveloperName": "My_Embedded_Service",
  "disabledPathPatterns": ["/category/gift-certificates(/|$)"]
}
```

Given the app runs paths like `/global/en-GB/category/gift-certificates`, the pattern above matches that exact page and any subpath under it (e.g. `/category/gift-certificates/details`), but not lookalikes such as `/category/gift-certificates-holiday`. `(/|$)` is a regex group meaning "followed by a slash, or end of string" — it anchors the match at a path-segment boundary.

To disable multiple pages, add more patterns:

```json
"disabledPathPatterns": [
  "/category/gift-certificates(/|$)",
  "/checkout(/|$)",
  "/account/passkeys$"
]
```

Use a Commerce Client bundle with the **1.57.0 prechat contract** or a compatible later version. The exact 1.57.0 and 1.71.3 bundles were checked. Identity linking/logout use `getAuthLinkKey()` and `eventHandlers.session.endConversation()`; their older 1.39.0 minimum does not establish prechat support. If the ready event or prechat setter is missing or fails, the integration hides the widget and blocks actions until reload.

To enable the server-side Token Bridge, also set `AGENT_MYDOMAIN` to the Core My Domain hostname, for example `example.my.salesforce.com`. This optional feature variable is server-only and must not use the `PUBLIC__` prefix.

Controlled environments that use a non-public Core domain can also set `AGENT_MYDOMAIN_ALLOWED_HOST` to the exact hostname in `AGENT_MYDOMAIN`. This server-only override does not accept schemes, ports, paths, or wildcards.

## Usage

- **Root layout** — `<CimulateAgent />` mounts when the resolved shopper-agent config's `enabled` is `true`. The resolver uses the env-var `enabled` (else `SHOPPER_AGENT_DEFAULTS.enabled`) and requires the four required fields. The resolver `resolveShopperAgentConfig(appConfig)` from `@/components/cimulate` returns `config.commerce.shopperAgent` when any required field is set (an incomplete one stays selected and disabled), else the legacy `config.cimulateAgent`. No extra wiring needed.
- **Open widget programmatically** — `openCimulateWidget()`, provider-aware `openAgentWidget()`, or `openAgentWidgetAndSendMessage()` from `@/components/cimulate`.
- **Identity linking** — After the SDK confirms a conversation belongs to the current storefront context, `linkCimulateIdentity()` obtains a single-use AuthLink key from the widget SDK, then sends only that key to the same-origin Token Bridge route. The route reads SLAS tokens from the server auth context and forwards them to Core. One retryable failure gets a bounded full-flow retry with a newly minted key. A final failure shows a toast (`shopperAgent.sessionError`) and logs only the stable error code — never raw SDK/network bodies.
- **Product links** — The backend sends each product link as a legacy SFRA `.html` URL on the backend origin, which the widget's same-origin `onNavigate` never handles. `CimulateUI` fixes the product links in the carousel card, product detail card and comparison view (`cimulate-product-links.ts`): it reads the product id from the URL (the `pid` parameter, or the last path segment minus `.html` when it has no `-`), rewrites the link's `href` to the storefront product address (site and locale prefix included), and opens the page through the storefront router on a plain click. Because the `href` itself is rewritten, hover, copy-link, Ctrl/Cmd-click and new-tab links use the storefront address too. When the id is not certain from the URL (the segment has a `-`, so it may be a `<slug>-<id>` or an id like `t-shirt-123`), it is looked up through Shopper SEO `getUrlMapping` (`/resource/product-url-mapping`); if that finds no product, the link keeps its backend URL rather than pointing at a storefront 404. Links in the agent's message text and card descriptions keep their URL. Product slots are matched by the widget's `cim-widget-*` CSS classes; if a widget release renames them, links fall back to the backend URL.

### Storefront context in prechat

Each new chat receives current storefront, messaging configuration, and public shopper values:

| Source | Routing attribute | Value |
| --- | --- | --- |
| `site.id` | `SiteId` | Current site ID |
| `locale.id` | `Locale` | Canonical locale, such as `en-US` |
| `locale.id` | `Language` | SFRA-compatible locale spelling, such as `en_US` |
| Selected `currency` | `Currency` | Current currency code |
| Public storefront origin | `DomainUrl` | Browser origin, including the port in local development |
| `salesforceOrgId` | `OrganizationId` | The Salesforce Core org ID used by messaging, not the Commerce API organization ID |
| Current public identity | `UsId` | Current shopper USID, or an empty string when unavailable |
| Merchant `routingAttributes.isCartMgmtSupported` | `isCartMgmtSupported` | Normalized `"true"` or `"false"`; defaults to `"false"` |

These values are added to initial options and set synchronously during prechat, before conversation creation. Current storefront, org, and available shopper values override matching merchant fields; unrelated attributes are preserved. An unavailable USID explicitly clears a configured value. Client-context-token guests do not expose a USID. No extra site/locale/currency environment variables or authentication fields are needed. The first widget load waits for the shopper's saved currency to be restored after hydration.

The cart-support flag preserves the merchant's explicit choice. Its default keeps product cards linked to storefront product pages. Setting it to `true` enables in-widget product details and Add to Cart controls; the widget reads this flag from its initial configuration, so a prechat-only update is insufficient. This flag and `cc_cartTransport` control different behavior: selecting the direct transport does not enable the flag. Reload the widget after changing that configuration.

The SFRA `CommerceClient-GetPrechatConfig` response also contains values for other SFRA integration steps. Storefront Next uses the following equivalents:

| SFRA response fields | Storefront Next handling |
| --- | --- |
| `RefreshToken`, `SfraAuthToken` | SLAS credentials are read and forwarded by the server-only AuthLink/Token Bridge flow. They are not automatically added to routing attributes. |
| `CsrfToken`, `CsrfTokenName` | SFRA controller-specific transport fields; they are not part of this storefront's prechat contract. |
| `action`, `queryString`, lowercase `locale` | SFRA controller response metadata; use `Locale` and `Language` above for conversation context. |
| `userEmail`, `customerID`, `userRegistered` | Authenticated API access uses the linked SLAS session. These literal profile fields are not generated by this adapter: email is not in its public session, and the SFRA customer identifier is not assumed to be a SCAPI customer ID. A deployment that requires these fields needs a verified source and an update strategy for login/account changes, which preserve the conversation and skip prechat. |
| `pageContext` | Page context requires its own deployment mapping. The SDK has a separate optional page-context mechanism; this adapter does not synthesize a `pageContext` routing payload. |

In local development, the browser Console logs `Shopper Agent prechat` with only `SiteId`, `Locale`, and `Currency` after the prechat setter succeeds. In Network, inspect the payload of `POST /iamessage/api/v2/conversation` for `routingAttributes`. The diagnostic is omitted from production builds.

Prechat runs before a new conversation, not before each message. An existing resumed conversation skips it. Confirm the case-sensitive Custom Client mappings for your deployment; the three names above were verified for the tested setup.

Every actual site, locale, or currency change starts a fresh chat. Returning from site A to B to A does not restore A's previous chat. The eager wrapper records changes even when the widget is unopened or hidden on a disabled route; it does not create a chat just to record a visit. Metadata contains public context, a switch counter, and optional chat/shopper identifiers; it never stores tokens.

When the browser restores a page from memory (BFCache), the wrapper pauses and hides chat, then checks fresh site, locale, currency, and public shopper identity with the private, uncached `/resource/cimulate-context` endpoint. If those values, saved ownership, and SDK state still match, the page and chat stay in place. Changed, unknown, or in-flight state reloads the page before chat can resume. This check runs only on a BFCache restore, not before each message.

A same-context page refresh may resume a chat only when its saved context, switch counter, shopper, and SDK conversation ID match. Unknown or mismatched SDK state is cleared before startup. For an already connected widget, the integration hides the previous chat, blocks actions, and calls the supported reset API. It waits for a different conversation ID, a replacement token, and matching current context before allowing messages or identity linking. Rapid changes settle on the latest context. Missing APIs, storage errors, or an unconfirmed reset leave chat unavailable until reload. Hidden chat portals are discovered once per transition; later DOM updates check only newly added element subtrees.

SDK startup includes authentication and an SSE connection before prechat. The host allows up to 90 seconds to reach prechat or a verified resume, then up to 75 seconds for creation. Reset has an overall 120-second limit; logout has a 75-second limit. Repeated UI events cannot extend these deadlines. Timed-out operations keep the widget unavailable, with a phase-specific diagnostic code. These are host limits, not SDK timing guarantees.

Programmatic messages use the supported async `eventHandlers.session.sendMessage` API, with the top-level `sendMessage` export as a fallback. They remain queued until the current conversation is confirmed. A failed or unconfirmed send is logged with a static diagnostic code and is not automatically retried.

### Concurrent chats on different sites

Cross-tab isolation is deferred; both widgets remain available. The public widget 1.71.5 still shares conversation/token storage and its cross-tab channel by org/deployment. Explicit `conversationId`/`continuationToken` options only seed those shared keys, and a resumed chat skips prechat. The current adapter cannot guarantee independent conversations or safe cross-context resets with that SDK.

Independent simultaneous contexts require SDK-supported session separation across storage, peer resume, cleanup, and callbacks, or actual separately provisioned deployments for the supported contexts. This limitation does not block the normal site/locale/currency reset work. No one-active-tab restriction is implemented. The storefront's existing shared authentication and currency preferences remain separate concerns; each chat must follow its tab's current provider values.

### Identity lifecycle: login, logout, account-switch, guest-rotation

`<CimulateAgent>` derives a non-sensitive identity snapshot (`siteId`, `userType`, and `usid` or `customerId`) from `useAuth()` + `useSite()` and passes it to `<CimulateWindow>`, which reacts to both the widget's conversation lifecycle and identity changes:

- **New conversation** — Prechat sets current context before creation. Identity linking starts after the SDK confirms the new conversation and token; a ready event alone is not proof of creation.
- **Resumed conversation** — Saved chat details are checked before startup. A matching SDK resume callback confirms ownership before identity linking or messages are allowed. A stored ID alone cannot authorize a resume.
- **Login, registration, account switch, and guest-identity rotation** — Re-link the verified current conversation. These changes preserve chat history. Saved shopper details are updated only after successful identity linking.
- **Logout** — Hide the private chat, block actions, and request `endConversation()`. A successful dispatch is not proof of completion: wait for the SDK's conversation state to be removed. A later open starts a guest conversation. Unsupported, failed, or unconfirmed termination leaves chat unavailable until reload.
- **Retry waits** — Honor `retryAfterSeconds` for the current link attempt. New lifecycle events cancel outdated waits, and active requests remain serialized. A bounded retry obtains a fresh AuthLink key.
- **Remounts and context changes** — A module-level controller keeps SDK callbacks, reset progress, and conversation ownership across component remounts. Site, locale, and currency changes invalidate old link work and require a fresh chat.

### Direct cart buttons

Use Commerce Client 1.69.0 for the full cart and coupon behavior described here. Direct cart buttons were introduced in 1.58.1. Add `"cc_cartTransport": "direct"` to the existing Shopper Agent config and set `commerceClientScriptSourceUrl` to a supported widget bundle. Reload open tabs after changing the config. The default is `agent`. Typed cart requests continue through the agent in either mode.

| Button | Storefront behavior |
| --- | --- |
| View Cart | Reads the active shopper's basket without creating one |
| Add to Cart | Adds the selected variant and quantity and creates a basket if needed |
| Update quantity or remove | Checks that the line still belongs to the selected product in the active basket |
| Apply coupon | Checks for duplicates and confirms the submitted code applied to the updated basket |

A new conversation receives the current storefront shopper ID. The storefront and widget share the same basket. Storefront edits and confirmed agent edits trigger a fresh read. Cart totals and controls are available while product images and variants load. Item, order, shipping, and coupon discounts are shown separately. The built-in cart links to standard storefront checkout. Product sets, configurable bundles, and bonus product selection use their storefront flows.

Each widget action has eight seconds from the click, including time spent waiting for earlier actions. A queued edit that expires before the request is sent can be retried immediately. If a sent write times out or its result cannot be confirmed, open **View Cart** after the request settles before making another change. The storefront never retries the edit automatically. This check follows the shopper across locale and currency changes in the same tab. If tab storage is unavailable, open **View Cart** before the first edit after a page reload.

#### Merchant cart iframe

Set `cc_storefrontCartPageUrl` to a root-relative path or HTTPS URL in direct mode. The widget uses a Cart component override first, then the configured iframe, then the built-in cart. Serve an embeddable page and configure its framing headers for the storefront origin. Use `disabledPathPatterns` to keep the Shopper Agent from loading again inside a storefront-hosted cart page.

After a same-origin embedded cart changes the basket successfully, it can notify the parent to refresh:

```js
window.parent.dispatchEvent(new window.parent.CustomEvent('commerceclient:cart-changed'));
```

Cross-origin cart pages need a merchant-provided message bridge and shopper-session integration.

## Security

The script URL is validated against trusted domains (`*.cimulate.ai`, `*.sfcc-store-internal.net`). CSP origins are contributed dynamically via `src/middlewares/csp-contributors/cimulate.ts`. SLAS access and refresh tokens remain server-only and are never accepted from the browser by the Token Bridge route.

## Deprecation of Existing Shopper Agent

This component is intended to replace `src/components/shopper-agent/` (MIAW). Once Cimulate integration is verified in production, the old shopper-agent folder can be deleted.
