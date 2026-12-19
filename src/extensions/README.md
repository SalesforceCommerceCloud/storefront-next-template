# Extensions Directory

This folder contains **feature extensions** that allow you to enhance and customize your storefront experience in a modular way.

## Purpose

The `extensions` directory is the central place for developing and managing reusable application extensions, such as UI widgets, backend integrations, or business logic add-ons. Files under each is self-contained and can be included individually, making it easy to add new features or integrations to your retail application. 

## Extension Target

### Component
Extension components can be inserted into target points defined in the main application. These target points are marked with the `UITarget` element, each identified by a unique targetId. For example:

```
<UITarget targetId='header.before.cart' />
```

To insert a component into a target point, configure the `target-config.json` file under `src/extensions/<your-extension>` folder. For example: 

```
{
    "components": [
        {
            "targetId": "header.before.cart",
            "path": "extensions/store-locator/components/header/store-locator-badge.tsx",
            "order": 0
        }
    ]
}
```
When more than one components target the same targetId, they'll be rendered in ascending order as specified.

### Context provider

Similarly, a custom context provider can also be inserted into the application root (root.tsx):

```
{
  "contextProviders": [
        {
            "path": "extensions/store-locator/providers/store-locator.tsx",
            "order": 0
        }
    ]
}
```

### Route
To add a custom route for an extension, simply create a new file under the `src/extensions/<your-extension>/routes` folder. Any file under this folder will be processed as a new route.

To leave route files out depending on the build, add `src/extensions/<your-extension>/route-config.ts` that default-exports `{ ignoredRouteFiles: string[] }` (globs relative to `routes/`, typed by `ExtensionRouteConfig` from `@salesforce/storefront-next-runtime/routing`). `flatRoutes()` reads it at route discovery, so it may read `process.env` but must not import app code (`@/...`). A `route-config.ts` that cannot be read, fails to load, or exports anything else fails route discovery with an error naming the file.

A project with no routes of its own, such as the minimal vertical, uses `extensionRoutes()` from `@salesforce/storefront-next-runtime/routing` as its whole route config: it returns only the routes of the extensions registered in `extensions/config.json`, and `route-config.ts` applies the same way. To add a route of its own, chain onto it: `export default extensionRoutes().then((routes) => [...routes, route('/x', 'routes/x.ts')]) satisfies Promise<RouteConfig>;`.

## Extension Integration
This folder contains only "net-new" files related to an extention. Integration changes, i.e., additional code changes to the core application, are made in files outside the extension folder. They're marked by special comment markers to indicate the annotated code snippet is a part of an extension.

Example integration code:

- A single line of code
```typescript
/** @sfdc-extension-line SFDC_EXT_STORE_LOCATOR */
import storeLocator from '@extensions/store-locator'
```

- A block of code
```typescript
{/* @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR */}
<li>
    <Link to="/store-locator" className="hover:underline">
        {uiStringsSL.footer.links.storeLocator}
    </Link>
</li>
{/* @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR */}

```

- An entire file
```typescript
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
...
```


## How Extensions Are Registered

Each extension is registered via the `config.json` file located in the `extensions` directory. Each entry is keyed by a unique marker string, which is used to mark code snippets where extension code is integrated with rest of the application. During the app creation process, a user chooses which extension to include based on the registry.

## Extensions Structure

Example structure:

```
src/extensions/
  config.json
  my-extension/
    index.ts
    [other extension files...]
  another-extension/
    index.ts
```

## Extension Internationalization

Extensions support internationalization (i18n) through the same i18next system used by the core application. Each extension can maintain its own translation files that are discovered and integrated during the build process (when you run `pnpm dev` or `pnpm build`).

### Adding Translations to Your Extension

Create translation files within your extension's `locales` directory:

```
src/extensions/
  my-extension/
    components/
    locales/
      en-US/
        translations.json
      it-IT/
        translations.json
    index.ts
```

Your extension's translations will automatically be namespaced as `extMyExtension` (using PascalCase of your extension folder name). This prevents namespace collisions with core application translations and other extensions.

### Usage Example

```typescript
import { useTranslation } from 'react-i18next';

export function MyExtensionComponent() {
    const { t } = useTranslation('extMyExtension');
    return <h1>{t('welcome')}</h1>;
}
```

For complete documentation on i18n, including usage patterns, best practices, and examples, see [README-I18N.md](../../docs/README-I18N.md#extension-translations).

## Per-Vertical Extension Overrides

Extensions live under canonical `src/extensions/<name>/` and ship to every vertical by default. A vertical can override individual extension files (a component, a translation file, a hook) by mirroring the path under its overlay:

```
src/
  extensions/
    store-locator/
      components/
        store-locator-badge.tsx        ← canonical
      locales/en-US/
        translations.json              ← canonical
  verticals/
    cosmetic/
      extensions/
        store-locator/
          components/
            store-locator-badge.tsx    ← cosmetic override
```

**How resolution works**: at dev time, the vertical-first Vite resolver (`vite-plugins/vertical-resolvers.ts`) checks `src/verticals/${VERTICAL}/<spec>` before canonical `src/<spec>` for any `@/...` import. At mirror time, `overlayVerticalSrcTree()` in `scripts/internal/mirror.mjs` copies vertical files over canonical so the customer artifact has a single flat tree with the override baked in. **The overlay only resolves when the consumer imports through the `@/...` alias** — sibling-relative imports bypass the resolver and pin the canonical file.

**Extension routes** (`src/extensions/<name>/routes/`) are merged into the route tree by the SDK's `flatRoutes()` (in `@salesforce/storefront-next-runtime/routing`). Per-vertical route overrides under `src/verticals/<name>/routes/` are merged on top — vertical wins on file-id collision. This applies to extension routes too, but the more common pattern is to override individual *files* the route imports.

The minimal vertical has no routes of its own: its `routes.ts` calls `extensionRoutes()`, so its route tree is exactly what the registered extensions contribute. When the vertical runs from source inside the monorepo, its registry is `src/verticals/minimal/extensions/config.json` and must list every extension it uses in full.

### Patching registry metadata (`defaultOn`, `enabled`)

The overrides above replace extension *files*. To change an extension's *registry* metadata for one vertical, add `src/verticals/<name>/extensions/config.json`. Unlike every other overlay file, it **merges** into the canonical `src/extensions/config.json` instead of replacing it, so the extension's `name`, `description`, `dependencies` and `folder` are preserved:

```json
{ "extensions": { "SFDC_EXT_SHOP_BY_STORE": { "defaultOn": true } } }
```

Only boolean `defaultOn` and `enabled` on known extension IDs are accepted. An unknown ID, any other key (including an unrecognized top-level key such as a singular `extension`) or a non-boolean value fails the mirror. The merge is needed because `sfnext create-storefront` reads the merged registry, not the overlay. Grocery uses this to enable Shop by Store by default. The monorepo source tree (the one with `src/verticals/`) enforces `enabled` as well, with the flags of the vertical named by `VERTICAL` applied on top of the canonical registry (only for IDs the canonical registry lists); without `VERTICAL`, the canonical registry alone decides. See `README-MIRROR-PROCESS.md` under `docs/internal/multi-vertical/` for the mirror details.

### Out of scope: net-new extensions per vertical

The aggregators (`pnpm locales:aggregate-extensions` and `pnpm config:aggregate-extensions`) scan canonical `src/extensions/` only — verticals can override files inside an existing extension, but they cannot register a *brand-new* extension that lives only under `src/verticals/<name>/extensions/<new-ext>/`. If a vertical needs a feature no other vertical has, add the extension under canonical and gate its UI through tokens or per-vertical config. File a follow-up if a true per-vertical extension surface is needed.
## Extension Configuration

Extensions can ship client-side configuration defaults (API keys, feature toggles, TTLs) without editing core files. Add a `config.ts` to your extension that default-exports a plain object; it is discovered and merged during the build process (when you run `pnpm dev` or `pnpm build`).

```
src/extensions/
  loqate-address-verification/
    components/
    config.ts
    index.ts
```

```typescript
// src/extensions/loqate-address-verification/config.ts
export default {
    apiKey: '',
    cacheTTL: 900000,
};
```

Your defaults are namespaced by the camelCase of the folder name, so the example above is available at `config.app.extension.loqateAddressVerification` with full type safety:

```typescript
// React component (client)
import { useConfig } from '@salesforce/storefront-next-runtime/config';

const config = useConfig();
const apiKey = config.app.extension?.loqateAddressVerification?.apiKey ?? '';
```

To read the same config in a route loader or action, use `getConfig` (the server-side accessor):

```typescript
// Loader, action, or server component
import { getConfig } from '@salesforce/storefront-next-runtime/config';

const config = getConfig();
const apiKey = config.app.extension?.loqateAddressVerification?.apiKey ?? '';
```

Merchants override values per environment with a `PUBLIC__` env var, no core-file edits:

```
PUBLIC__app__extension__loqateAddressVerification__apiKey=123456
```

Notes:
- **`config.ts` is client-side and `PUBLIC__`.** Values are exposed to the browser via `window.__APP_CONFIG__`. Never put server-only secrets here — read those from `process.env` in a server route, or use `server-config.ts` (below) for static server-only defaults. See [README-CONFIG.md](../../docs/README-CONFIG.md).
- **Author the default as a plain object, no `as const`,** so merchants can override it and the value types stay widened (`apiKey: string`, not the literal `''`).
- **Use JSON-serializable values only** (strings, numbers, booleans, arrays, nested objects) — config is serialized into `window.__APP_CONFIG__`. Functions, `Date`, `Map`, etc. don't survive serialization and aren't supported.
- **Use a folder name of letters, digits, and hyphens that starts with a letter** (`loqate-address-verification`). The build fails fast if a folder name can't form a valid config key.
- **Don't import core config** (`config.server.ts`, `src/types/config.ts`) from `config.ts` — keep it a leaf module of defaults.
- The discovered defaults are written to `src/extensions/config/index.ts` (auto-generated; do not edit). This is distinct from the `config.json` extension *registry* in this same directory.

### Server-only extension config

For values an extension needs at runtime that must **never** reach the browser — vendor-side SCAPI service overrides, retry budgets, internal-only endpoints — drop a `server-config.ts` next to `config.ts`:

```
src/extensions/
  loqate-address-verification/
    components/
    config.ts           # client-public defaults (app.extension)
    server-config.ts    # server-only defaults  (app.serverExtension)
    index.ts
```

```typescript
// src/extensions/loqate-address-verification/server-config.ts
export default {
    scapiOverride: '',
    retryBudget: 3,
};
```

Reach the value from a server loader, action, or middleware — `useConfig().serverExtension` is a TypeScript error on the client (the namespace is stripped from `useConfig()`'s return type) and the runtime value would be `undefined` even with a cast:

```typescript
// Loader, action, or server-only middleware
import { getConfig } from '@salesforce/storefront-next-runtime/config';

const config = getConfig(context);
const override = config.serverExtension?.loqateAddressVerification?.scapiOverride ?? '';
```

The same authoring rules apply (plain object literal, JSON-serializable static values, hyphen-cased folder), with three differences:

- **No `PUBLIC__` override path.** Server-only defaults are not merchant-configurable via env vars — by design. For values that must vary per environment, the existing `process.env.*` path in a server route is the right tool.
- **No client access.** Three layers stop a client module from reading these values: (1) `useConfig()` is type-narrowed to omit `app.serverExtension`, (2) the client config extractor strips the namespace before `window.__APP_CONFIG__`, (3) a Vite plugin fails the build if any client chunk imports `src/extensions/config/server`. Reads belong in server-only code.
- **Different namespace.** Values land at `config.app.serverExtension.<camelCaseFolder>`, parallel to `config.app.extension.<camelCaseFolder>`.

The discovered defaults are written to `src/extensions/config/server.ts` (auto-generated; do not edit). The same AST validator runs over `server-config.ts` — anything beyond a static object literal still throws, including `process.env` reads.

## Generating Installation/Uninstallation Instructions
If you’re building an extension for customer distribution, you can generate installation and uninstallation instructions that both humans and LLMs can follow to complete the install/uninstall steps.
```
npx @salesforce/storefront-next-dev create-instructions -d /path/to/this/project -c /path/to/src/extensions/config.json -e SFDC_EXT_STORE_LOCATOR -p https://github.com/your/template.git -f /path/to/src/extensions/your-extension
```
 Complete options:

 - `-d, --project-directory <dir>`: Project directory
- `-c, --extension-config <config>`: Extension config JSON file location
- `-e, --extension <extension>`: Extension marker value (e.g. SFDC_EXT_featureA)
- `-p, --template-repo <repo>`: Your storefront template repo URL (default: https://github.com/SalesforceCommerceCloud/storefront-next-template.git)
- `-b, --branch <branch>`: PWA repo branch (default: main)
- `-f, --files <files...>`: Specific files/folder to include (relative to project directory, e.g., src/extensions/store-locator)
- `-o, --output-dir <dir>`: Output directory (default: ./instructions)

## `config.json` Schema

Each `config.json` must adhere to the following schema:

| Field                         | Type     | Required | Description                                                                   |
| ----------------------------- | -------- | -------- | ----------------------------------------------------------------------------- |
| `name`                        | string   | yes      | Human-readable name of the extension                                          |
| `description`                 | string   | yes      | A short description of what the extension does                                |
| `installationInstructions`    | string   | no       | (Optional) Path to file with installation instructions                        |
| `uninstallationInstructions`  | string   | no       | (Optional) Path to the uninstallation instructions: an agent file (`.mdc`) or a script (`.mjs`/`.js`) that `sfnext` runs; see below |
| `folder`                      | string   | no       | (Optional) Folder under `src/extensions/` with extension-specific code; one outside it is refused |
| `files`                       | string[] | no       | (Optional) Project-root-relative paths of files the extension keeps in its folder but that belong at that path in the project; see below |
| `defaultOn`                   | boolean  | no       | (Optional) Preselect the extension in `sfnext create-storefront` and enable it with `--defaults`. Omitted means on; `false` makes the extension opt-in, and switches it off in a project that does not set `enabled`. A vertical can patch it (see [Per-Vertical Extension Overrides](#per-vertical-extension-overrides)) |
| `enabled`                     | boolean  | no       | (Optional) Whether the extension is part of the project; see [Disabling an extension](#disabling-an-extension). Omitted means the value of `defaultOn`, else on. `sfnext create-storefront` and `sfnext extensions install` write `enabled: true` for the extensions they keep |
| `dependencies`                | string[] | no       | Keys of extensions this one requires                                          |

Top-level fields next to `extensions`:

| Field             | Type   | Description                                                                                                                      |
| ----------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `required` | number \| string[] | A number is the fewest extensions a project may have enabled. A list holds extension keys that are always copied into a project and can never be removed (project creation enables them, `sfnext extensions remove` refuses them). Enforced by `create-storefront`, the trimmer and `sfnext extensions remove`. Declare it only in a registry that must never be installed bare (the `minimal` vertical) |

Keys are matched as substrings in marker comments, so no key may be a substring of another; the registry is rejected otherwise.

### Disabling an extension

Set `enabled` to `false` in `src/extensions/config.json` to keep an extension out of a project that still holds its source, such as a clone of the template repository. The build leaves it out; nothing of it is packaged or runs.

```json
"SFDC_EXT_STORE_LOCATOR": { "name": "Store Locator", "enabled": false }
```

| Left out | How |
| -------- | --- |
| Routes, locales, extension config, targets and action hooks | The SDK scanners skip the extension's folder |
| Code guarded by `@sfdc-extension-*` markers | Removed from every module before it is bundled, and from `config.server.ts` when it is loaded |
| The GraphQL operations plugin of the GraphQL BFF | Not added |

Only the app (dev server and build) leaves a disabled extension out. Tests and stories still cover disabled extensions: under Vitest the SDK reads every extension as enabled, and Storybook loads every story.

The build fails when the states do not add up: an enabled extension depends on a disabled one, or fewer extensions stay enabled than `required` demands. It also fails when a module carrying an `@sfdc-extension-file` marker of a disabled extension is still imported; guard that import with an `@sfdc-extension-line` marker. The dev server restarts when `config.json` changes.

A folder no registry entry owns stays part of the project, except that `sfnext locales aggregate-extensions` only picks up the locales of registered extensions. Without a `config.json` nothing is switched off.

### Extension files

Routes, locales and config are merged by scanning the extension folders; nothing does that for other files. A file that belongs at a path of the project outside the extension folder, and should leave with the extension, is kept at the same path inside the folder and listed in `files`: `docs/README-X.md` is kept at `src/extensions/<folder>/docs/README-X.md`. `sfnext` moves it to `docs/README-X.md` when the extension is enabled (project creation, `sfnext extensions install`) and deletes `docs/README-X.md` when it is removed. A file of a disabled extension never leaves its folder, so deleting the folder removes it. A file the project already has is kept. `sfnext extensions install` also takes the file from the source project's `docs/README-X.md` when that project has moved it already, as a generated project has. An entry names a file, not a directory. An entry is a `/`-separated relative path without `.` or `..` segments, and the file may not resolve, symlinks included, outside the extension folder.

Write relative links in such a file, and in files that link to it, for the place the file has in the extension folder. When `sfnext` moves the file it rewrites the relative links inside it and the relative links to it in the project's `.md` and `.mdc` files, so they still reach their targets. Links in fenced code blocks, links with a scheme, an absolute path, a `%` escape or a parenthesis, fragment-only links and footnote definitions are left alone.

### Uninstall scripts

Markers only reach `.ts`/`.tsx` files, and the trimmer only deletes `src/extensions/<folder>`. An extension that also owns files, `package.json` entries or text lines elsewhere names an uninstall script in `uninstallationInstructions`, for example `instructions/uninstall-graphql-transport-http.mjs`. The trimmer runs it when the extension is disabled, before marker processing, at project creation and in `sfnext extensions remove`. A `.mdc` file is not run; it stays an instruction for an agent.

The script's default export receives `{ projectDirectory, strict }` and returns `{ modified, warnings }`: the absolute paths it edited, and the rules that found nothing in the project. A project may have changed those files, so unmatched rules only warn. With `strict` (`sfnext extensions remove --strict`, used in CI to catch rules that went stale) the script throws instead. The script should plan every edit before it writes, so a failing run leaves the project as it was, and be idempotent. Edited `.json` files are formatted afterwards. The path must stay inside the project, lexically and through symlinks.

A script runs with the permissions of the CLI, and `create-storefront` also runs the scripts of the extensions you do not select. Only generate projects from templates you trust.

### Example `config.json`

```json
"SFDC_EXT_PRODUCT_REVIEW": {
  "name": "Product Review",
  "description": "Product review allows a user to see reviews of a product and create new reviews.",
  "installationInstructions": "instructions/install-product-review.mdc",
  "uninstallationInstructions": "instructions/uninstall-product-review.mdc",
  "folder": "product-review"
}
```

## Action Hooks

Action hooks let extensions run server-side logic at specific points in the checkout flow — for example, fraud screening after contact info is submitted, address verification, or payment tokenization before order placement.

### Action Hooks vs SCAPI Hooks

Action hooks and SCAPI hooks operate at different layers and are complementary:

- **Action hooks** run in the **storefront (head)** during server action execution. Use them for logic that belongs in the presentation layer — fraud screening, address verification, payment tokenization/3DS, or enriching data between checkout steps. They have access to the React Router action context and can read/modify the response before it reaches the client.
- **SCAPI hooks** run in the **Commerce Cloud backend** when SCAPI endpoints are called. Use them for logic that should apply regardless of which head (or headless client) is calling the API — order-level validations, inventory holds, pricing overrides, or backend workflow triggers.

**Rule of thumb:** If the logic depends on the storefront UI flow or needs to gate a checkout step before/after an API call, use an action hook. If the logic should enforce a business rule at the API layer for all consumers, use an SCAPI hook.

### How They Work

Each checkout server action contains calls to `runHook(hookId, context)`. When your extension registers a handler for a given `hookId`, it runs as part of a **waterfall**: handlers execute in series (ordered by `order`), each receiving the previous handler's output. If no handlers are registered for a hook, the original context passes through unchanged.

Handlers receive an `ActionHookContext` with:
- `data` — the action's current data (e.g., basket, payment info, address)
- `actionContext` — the React Router action context (for API access)

Handlers can:
- **Enrich**: Return modified `data` to add information for the next step
- **Transform**: Return modified `data` to change values (e.g., filter shipping methods)
- **Abort**: Throw an `ActionHookError` to stop the action and return a user-facing error

### Registering Action Hooks

Add an `actionHooks` array to your extension's `target-config.json`:

```json
{
    "components": [],
    "actionHooks": [
        {
            "hookId": "sfcc.checkout.fraud.afterSubmitContactInfo",
            "handler": "extensions/my-extension/hooks/fraud-check.ts",
            "order": 0
        },
        {
            "hookId": "sfcc.checkout.payments.beforePlaceOrder",
            "handler": "extensions/my-extension/hooks/tokenize-payment.ts",
            "order": 0
        }
    ]
}
```

When multiple extensions register handlers for the same `hookId`, they run in ascending `order`.

### Writing a Handler

A handler is a default-exported async function that receives the hook context and returns it (potentially modified):

```typescript
import type { ActionHookContext } from '@/targets/action-hook.server';
import { ActionHookError } from '@/targets/action-hook.server';

export default async function fraudCheck(context: ActionHookContext) {
    const { data, actionContext } = context;

    const result = await callFraudService(data.email);

    if (result.blocked) {
        // Throwing ActionHookError aborts the action with a user-facing message
        throw new ActionHookError(
            'Order cannot be processed. Please contact support.',
            'sfcc.checkout.fraud.afterSubmitContactInfo',
            'contactInfo'
        );
    }

    // Return context to continue the action (modify data if needed)
    return context;
}
```

### Error Handling: Blocking vs Non-Blocking Hooks

Hooks are classified by where they appear in the checkout flow:

**Blocking hooks** (pre-order gates) — if the handler throws an unexpected error, the action fails. These hooks guard critical operations and must succeed before proceeding:
- `sfcc.checkout.fraud.beforePlace`
- `sfcc.checkout.payments.beforePlaceOrder`

**Non-blocking hooks** (post-action enrichment) — if the handler throws an unexpected error, the action logs the error and continues. These hooks enrich or observe but should not prevent checkout:
- `sfcc.checkout.fraud.afterSubmitContactInfo`
- `sfcc.checkout.addressVerification.afterSubmitShippingAddress`
- `sfcc.checkout.shipping.afterMethodsFetch`
- `sfcc.checkout.shipping.afterMethodSelect`
- `sfcc.checkout.payments.afterSubmitPayment`
- `sfcc.checkout.payments.afterPlaceOrder`

In both cases, throwing `ActionHookError` intentionally aborts the action with a user-facing error response. The blocking/non-blocking distinction only affects what happens when an *unexpected* error occurs.

### Timeout and Per-Handler Isolation

Each handler has a **5-second timeout**. If a handler exceeds this limit, it is treated the same as an unexpected error — the behavior depends on whether the hook is blocking or non-blocking.

When multiple handlers are registered for the same hook ID, they run in series (waterfall). Error isolation is per-handler:

- **Non-blocking hooks**: a failing handler is logged and skipped; the next handler receives the last successful context. The remaining handlers still run.
- **Blocking hooks**: any handler failure (including timeout) immediately aborts the waterfall and fails the action.

### Available Hook IDs

| Hook ID | Server Action | Blocking | Description |
|---------|---------------|----------|-------------|
| `sfcc.checkout.fraud.afterSubmitContactInfo` | submit-contact-info | No | Fraud/identity checks after email and phone are saved |
| `sfcc.checkout.addressVerification.afterSubmitShippingAddress` | submit-shipping-address | No | Address verification after shipping address is saved |
| `sfcc.checkout.shipping.afterMethodsFetch` | submit-shipping-address | No | Enrich or filter shipping methods after fetch |
| `sfcc.checkout.shipping.afterMethodSelect` | submit-shipping-options | No | Post-processing after shipping method selection |
| `sfcc.checkout.payments.afterSubmitPayment` | submit-payment | No | Post-processing after payment instrument is added (e.g., tokenization) |
| `sfcc.checkout.fraud.beforePlace` | place-order | Yes | Fraud gate before order creation |
| `sfcc.checkout.payments.beforePlaceOrder` | place-order | Yes | Payment gate before order creation (e.g., 3DS verification) |
| `sfcc.checkout.payments.afterPlaceOrder` | place-order | No | Post-order processing (e.g., capture, analytics) |

### Build-Time Optimization

Action hooks use a **virtual module** (`virtual:action-hooks`) generated by the Vite plugin at build time. The plugin reads all `target-config.json` files, collects `actionHooks` entries, and generates a module that imports only the registered handlers. If no handlers are registered for any hook, the generated module is a no-op passthrough — no extension code is included in the bundle.

### Testing with Action Hooks

In Vitest, the virtual module is replaced by a mock alias (configured in `vite.config.ts`) that passes context through unchanged. To test your handler in isolation, import and call it directly:

```typescript
import myHandler from '@/extensions/my-extension/hooks/my-handler';

test('handler enriches data', async () => {
    const context = { data: { basket: mockBasket }, actionContext: {} };
    const result = await myHandler(context);
    expect(result.data.basket.customField).toBe('enriched');
});
```

## Adding an Extension

1. Create a new subdirectory in `src/extensions/`.
2. Add your extension code files.
3. Add your extension integration code.
4. Generate install/uninstall instructions.
5. Create a new entry in `config.json` per the schema above.
