//#region src/extensions/states.d.ts
/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/**
 * The part of an extension registry entry (`src/extensions/config.json`) that decides whether the extension is on.
 * Structural on purpose: the registry type of the CLI (`ExtensionMeta`) satisfies it.
 */
type ExtensionEntry = {
  /** The state of the extension in this project. When absent, `defaultOn` decides. */
  enabled?: boolean;
  /** Preselection when a project is generated. Also the state of an entry that has no `enabled`. Absent means on. */
  defaultOn?: boolean;
  /** Folder under `src/extensions`. */
  folder?: string;
  /** Keys of the extensions this one needs. */
  dependencies?: string[];
};
/** An extension registry: `src/extensions/config.json`. */
type ExtensionRegistry = {
  extensions: Record<string, ExtensionEntry>;
  /** A minimum number of extensions that stay on, or the keys of the extensions a project can never do without. */
  required?: number | string[];
};
/** Effective on/off state per extension key. */
type ExtensionStates = Record<string, boolean>;
/**
 * Whether an extension is on: `enabled`, else `defaultOn`, else on. This is the one place the rule lives.
 */
declare function isExtensionEnabled(entry: Pick<ExtensionEntry, 'enabled' | 'defaultOn'>): boolean;
/** The effective state of every extension of the registry, keyed by extension key. */
declare function resolveExtensionStates(registry: Pick<ExtensionRegistry, 'extensions'>): ExtensionStates;
/** The keys that are on, in the order of `states`. */
declare function getEnabledExtensionKeys(states: ExtensionStates): string[];
/**
 * Whether the extension folder `folder` takes part in the project: it does while any registry entry that owns it is
 * on. A folder no entry owns (an extension of the project itself that was never registered) and a missing registry
 * leave it on, so enforcing `enabled` never switches off something that was not registered.
 */
declare function isExtensionFolderEnabled(registry: ExtensionRegistry | undefined, folder: string): boolean;
/** The folders of `folders` that take part in the project, in their order. See `isExtensionFolderEnabled`. */
declare function filterEnabledExtensionFolders(registry: ExtensionRegistry | undefined, folders: string[]): string[];
//#endregion
//#region src/extensions/read-registry.d.ts
/** File name of the registry inside the extensions directory. */
declare const EXTENSION_REGISTRY_FILE = "config.json";
/**
 * Every file the registry returned by `readExtensionRegistry` is built from, whether or not it exists yet: the
 * registry of `extensionsDirectory`, then the one of the vertical named by `VERTICAL`. A watcher on these files sees
 * every change that can alter the registry, including the vertical creating its file.
 *
 * Environment variables:
 * - `VERTICAL` (optional, e.g. `grocery`): adds the registry of that vertical in the monorepo source tree.
 *
 * @param extensionsDirectory - The `src/extensions` directory of the project
 */
declare function getExtensionRegistryFiles(extensionsDirectory: string): string[];
/**
 * Reads the extension registry `<extensionsDirectory>/config.json`. Server-only: it uses Node file APIs.
 *
 * No registry file yields `undefined`: such a project has no registered extensions, so nothing is switched off. In
 * the monorepo source tree (`src/verticals` next to the extensions directory) the registry is read the same way, with
 * the flags of the vertical named by the `VERTICAL` environment variable applied on top (see `applyVerticalFlags`); no
 * `VERTICAL` means the canonical registry. A registry that cannot be read or does not have the expected shape throws,
 * naming the file; a wrong `enabled` (a string, say) must never be read as "on".
 *
 * Environment variables:
 * - `VERTICAL` (optional, e.g. `grocery`): the vertical whose registry flags apply in the monorepo source tree. Not
 *   read in a flat project.
 * - `VITEST` (set by Vitest, `true`): every extension reads as enabled, whatever the flags say, so a test run covers
 *   the code of disabled extensions too. The dev server and the build never run under Vitest.
 *
 * @param extensionsDirectory - The `src/extensions` directory of the project
 */
declare function readExtensionRegistry(extensionsDirectory: string): Promise<ExtensionRegistry | undefined>;
/** Synchronous `readExtensionRegistry`, for build steps that cannot await. */
declare function readExtensionRegistrySync(extensionsDirectory: string): ExtensionRegistry | undefined;
//#endregion
//#region src/extensions/trim-source.d.ts
/** Substring every extension marker contains; a source without it needs no trimming. */
declare const EXTENSION_MARKER = "@sfdc-extension";
type TrimSourceOptions = {
  /** Leave an empty line where a line was removed, so the line numbers of what remains do not move. */
  preserveLines?: boolean;
  /** Receives a message for each marker that matches no extension; without it such markers are ignored silently. */
  warn?: (message: string) => void;
};
/** What the markers of a source file make of it: the file as a whole is dropped, or this (possibly unchanged) source stays. */
type TrimmedSource = {
  removed: true;
  extension: string;
} | {
  removed: false;
  source: string;
};
/**
 * Apply the extension markers of one source file to the enabled/disabled states: `@sfdc-extension-file` drops the
 * file of a disabled extension, `@sfdc-extension-line` drops its marker and the line below, and
 * `@sfdc-extension-block-start`/`-end` drop everything in between. Pure: the trimmer writes the result to disk, the
 * build gate hands it to the bundler.
 *
 * @param source - The source file's content
 * @param extensions - Enabled (`true`) or disabled (`false`) per extension key; must not be empty
 * @param filePath - Only for messages
 * @param options - See `TrimSourceOptions`
 * @throws When block markers do not pair up
 */
declare function trimSource(source: string, extensions: ExtensionStates, filePath: string, options?: TrimSourceOptions): TrimmedSource;
//#endregion
//#region src/extensions/import-with-extension-states.d.ts
/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/** The part of a jiti instance this module needs. */
interface ExtensionImporter {
  import(id: string): Promise<unknown>;
  evalModule(source: string, options?: {
    filename?: string;
    ext?: string;
    async?: boolean;
  }): unknown;
}
/**
 * Imports a TypeScript file through jiti with the code of disabled extensions left out, so a file such as
 * `config.server.ts` that is loaded outside the Vite module graph sees the same extension states as the build.
 *
 * The states come from `<projectDirectory>/src/extensions/config.json`. A project without that registry, a registry
 * without a disabled extension, and a file without `@sfdc-extension` markers are imported unchanged.
 *
 * Environment variables (read by `readExtensionRegistrySync`, which supplies the registry):
 * - `VERTICAL` (optional, e.g. `grocery`): in the monorepo source tree, the vertical whose registry flags apply.
 * - `VITEST` (set by Vitest, `true`): every extension reads as enabled, so the file is imported unchanged.
 *
 * @param importer - A jiti instance
 * @param file - Absolute path of the TypeScript file
 * @param projectDirectory - Project root, which holds `src/extensions/config.json`
 * @throws When the registry is invalid or the markers of the file do not pair up
 */
declare function importWithExtensionStates(importer: ExtensionImporter, file: string, projectDirectory: string): Promise<unknown>;
//#endregion
export { EXTENSION_MARKER, EXTENSION_REGISTRY_FILE, type ExtensionEntry, type ExtensionImporter, type ExtensionRegistry, type ExtensionStates, type TrimSourceOptions, type TrimmedSource, filterEnabledExtensionFolders, getEnabledExtensionKeys, getExtensionRegistryFiles, importWithExtensionStates, isExtensionEnabled, isExtensionFolderEnabled, readExtensionRegistry, readExtensionRegistrySync, resolveExtensionStates, trimSource };
//# sourceMappingURL=extensions.d.ts.map