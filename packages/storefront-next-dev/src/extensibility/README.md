# Commerce backend selection

`create-storefront` chooses one commerce backend before optional extensions. B2C is the highlighted interactive choice and the `--defaults` value. An explicit `--commerce-backend b2b` selects B2B; cancelling the question stops generation.

```bash
sfnext create-storefront --name my-store --defaults
sfnext create-storefront --name my-b2b-store --commerce-backend b2b --template /path/to/b2b-template
```

Built-in published vertical templates are B2C-only. Selecting B2B requires a compatible custom URL/local template containing the B2B implementation; stripping cannot convert a retail template into one.

## Template metadata

Declare template compatibility in `package.json`. Templates without this declaration retain the B2C assumption.

```json
{
    "storefrontNext": {
        "supportedCommerceBackends": ["b2b"]
    }
}
```

List both values only when the template actually includes both implementations and their selection points. Generation records the resolved value as `storefrontNext.commerceBackend`. That value fixes the generated project's backend and prevents another create-storefront run from treating it as a switchable template. Local dependency edits and other package metadata are preserved.

## Minimal backend exceptions

Backend markers are independent of optional-extension markers. All unmarked source remains unchanged for both backends; only explicitly marked exceptions are selected. Supported files are `.ts`, `.tsx`, `.d.ts`, `.md` and `.html`. Markdown/HTML also accept `<!-- @sfdc-backend-block-start b2c -->` and matching end, line or file comments. Use standalone comment lines:

```typescript
// @sfdc-backend-line b2c
import RetailCart from './retail-cart';

// @sfdc-backend-block-start b2c
registerRetailCart();
registerRetailCartListeners();
// @sfdc-backend-block-end b2c
```

```tsx
{/* @sfdc-backend-block-start b2b */}
<NativeCart />
{/* @sfdc-backend-block-end b2b */}
```

`// @sfdc-backend-file b2b` selects a whole file. Retained backend markers are removed; the generated project has no runtime backend switch. Block markers can nest. A line marker guards exactly the following nonblank source line, not a multiline statement or another marker. Malformed/unknown/unbalanced backend markers abort before any backend-marked source is written or deleted.

Use block guards when combining backend and optional-extension markers. A line marker must guard source, not another marker; otherwise one stripping pass could leave the other marker guarding the wrong line.

Prefer shared code and small selected components over large alternating blocks. Whole-file markers belong to their source implementation: do not mark the canonical B2C file and blindly carry its marker onto a B2B replacement at the same path. Imports, registrations and tests must still agree after selection; the stripper does not repair them or infer ownership.

Keep selection markers in hand-authored source, not generator-owned output. Extension trimming regenerates locale barrels from selected extension folders. A SCAPI schema sidecar may declare `extension` (its extension config key); deselecting that extension removes the schema/generated artifacts and regenerates the client registry. Unowned merchant schemas are retained.

This pass runs during customer project creation before optional-extension trimming. Template flattening applies it **after** overlays replace canonical files, so file ownership always comes from the winning implementation.

Use `commerceBackendPlugin` from `@salesforce/storefront-next-dev` in Vite and standalone test/Storybook configurations to apply the same parser before module transforms and dependency scanning. It reads `storefrontNext.commerceBackend` (B2C when absent); authoring templates can pass `{ backend: 'b2b' }` explicitly. A fixed project's backend cannot be overridden. Importing a whole file excluded from the selected backend fails: select its importer or provide a matching replacement too. TypeScript and lint inspect source files directly; use selected composition modules for backend-specific types rather than expecting comment fences to change the TypeScript program.

The parser and filesystem pass are exported from `@salesforce/storefront-next-dev/commerce-backend` for template tooling. JSON/YAML, assets and setup prompts still need separate structured/file selection. Route-config execution and test collection must select files explicitly; Vite module transforms do not govern discovery.

## Optional extensions

Extensions may declare `supportedCommerceBackends` alongside their existing metadata:

```json
{
    "supportedCommerceBackends": ["b2c", "b2b"]
}
```

Missing metadata means B2C-only. The CLI offers an extension only if it and every dependency support the selected backend. If none qualify, it skips the extension question and still trims all unsupported extension references/folders using the complete configuration. An empty optional selection stays valid; a cancelled prompt does not.

Compatibility also applies to later extension installation, using the generated project's recorded backend. Existing B2C extension defaults and dependency auto-selection remain intact. Compatibility metadata is a support declaration, not proof that a feature has been qualified on that backend.
