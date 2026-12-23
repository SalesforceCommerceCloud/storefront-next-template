import { ExtensionStates } from "@salesforce/storefront-next-runtime/extensions";

//#region src/extensibility/extension-config.d.ts

type ExtensionMeta = {
  name: string;
  description: string;
  installationInstructions: string;
  /**
   * How to remove what markers and the extension folder do not cover. Either an agent instruction (`.mdc`) or a
   * script (`.mjs`/`.js`, relative to the project root) that `sfnext` runs when the extension is disabled.
   *
   * A script's default export receives `{ projectDirectory: string; strict: boolean }` and returns
   * `{ modified: string[]; warnings: string[] }`: the absolute paths it edited, and the rules that found nothing.
   * With `strict` it throws instead of returning warnings. It should plan every edit before it writes, so that a
   * failing run leaves the project as it was.
   */
  uninstallationInstructions: string;
  /** Folder under `src/extensions`. */
  folder: string;
  dependencies: string[];
  /**
   * Files the extension keeps in its folder that belong at the same path in the project, relative to the project
   * root: `docs/README-X.md` is kept at `<folder>/docs/README-X.md` and ends up at `docs/README-X.md`. They leave
   * with the extension: `sfnext` moves them when the extension is enabled (project generation,
   * `extensions install`) and deletes them when it is removed. A file the project already has is kept.
   */
  files?: string[];
  /**
   * Whether `sfnext create-storefront` enables this extension by default (interactive preselection and
   * `--defaults`). A missing value means on; set `false` to make an extension opt-in. It is also the fallback for
   * `enabled`. A vertical can set it via `src/verticals/<name>/extensions/config.json`, merged into the canonical
   * registry at mirror time.
   */
  defaultOn?: boolean;
  /** Missing metadata preserves the existing B2C-only compatibility assumption. */
  supportedCommerceBackends?: CommerceBackend[];
  /**
   * Whether the extension is part of this project. A disabled extension stays on disk but is kept out of the
   * build: its routes, targets, locales, config and marker-guarded code are not bundled. A missing value falls
   * back to `defaultOn`, then to `true`. `sfnext create-storefront` and `sfnext extensions install` write
   * `enabled: true` for the extensions a project keeps.
   */
  enabled?: boolean;
};
declare const ExtensionConfig: {
  extensions: Record<string, ExtensionMeta>;
  /**
   * What every project must keep enabled. A number is the fewest extensions that may stay enabled. A list holds the
   * keys of extensions that are always copied into a project and can never be removed.
   */
  required?: number | string[];
};
//#endregion
//#region src/extensibility/dependency-utils.d.ts

type ExtensionConfig$1 = {
  extensions: Record<string, ExtensionMeta>;
  /** A minimum number of enabled extensions, or the keys of the extensions a project can never do without. */
  required?: number | string[];
};
//#endregion
//#region src/extensibility/commerce-backend.d.ts

declare const COMMERCE_BACKENDS: readonly ["b2c", "b2b"];
type CommerceBackend = (typeof COMMERCE_BACKENDS)[number];
/** Validate the single architectural choice before any source is stripped. */
declare function parseCommerceBackend(value: unknown): CommerceBackend;
/**
 * Filter choices including their transitive dependencies. Keep the complete configuration for
 * trimming: unsupported choices still need their folders and guarded references removed.
 */
declare function getCompatibleExtensionKeys(config: ExtensionConfig$1, backend: CommerceBackend): string[];
//#endregion
//#region src/extensibility/backend-markers.d.ts
/**
 * Select only explicit backend exceptions; unmarked code is shared and retained verbatim.
 * Markers occupy their own comment line. Retained markers are removed too, so generated
 * projects contain the selected implementation, not a runtime B2B/B2C switch.
 * Returns null for a whole file belonging to the other backend. Validation is side-effect-free.
 */
declare function stripBackendMarkers(source: string, backend: CommerceBackend, filePath: string): string | null;
//#endregion
//#region src/extensibility/trim-extensions.d.ts
/**
 * Apply the required backend choice independently of optional extensions, including when
 * no extensions exist. Validate every backend fence before changing any source files.
 * Unmarked files are retained; this pass does not infer file ownership or repair imports.
 */
declare function trimCommerceBackend(directory: string, backend?: CommerceBackend): void;
type TrimOptions = {
  /**
   * Passed to the uninstall scripts of disabled extensions: fail instead of warning when one of their rules
   * matches nothing in the project.
   */
  strict?: boolean;
  /** Removal keeps the activation state of retained extensions. Generation enables the selected ones. */
  preserveEnabled?: boolean;
};
declare function trimExtensions(directory: string, selectedExtensions?: Partial<ExtensionStates>, extensionConfig?: typeof ExtensionConfig, options?: TrimOptions): Promise<void>;
//#endregion
export { type CommerceBackend, getCompatibleExtensionKeys, parseCommerceBackend, stripBackendMarkers, trimCommerceBackend, trimExtensions };
//# sourceMappingURL=index.d.ts.map