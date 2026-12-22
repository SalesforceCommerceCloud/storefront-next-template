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
export type ExtensionEntry = {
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
export type ExtensionRegistry = {
    extensions: Record<string, ExtensionEntry>;
    /** A minimum number of extensions that stay on, or the keys of the extensions a project can never do without. */
    required?: number | string[];
};

/** Effective on/off state per extension key. */
export type ExtensionStates = Record<string, boolean>;

/**
 * Whether an extension is on: `enabled`, else `defaultOn`, else on. This is the one place the rule lives.
 */
export function isExtensionEnabled(entry: Pick<ExtensionEntry, 'enabled' | 'defaultOn'>): boolean {
    return entry.enabled ?? entry.defaultOn ?? true;
}

/** The effective state of every extension of the registry, keyed by extension key. */
export function resolveExtensionStates(registry: Pick<ExtensionRegistry, 'extensions'>): ExtensionStates {
    return Object.fromEntries(
        Object.entries(registry.extensions).map(([key, entry]) => [key, isExtensionEnabled(entry)])
    );
}

/** The keys that are on, in the order of `states`. */
export function getEnabledExtensionKeys(states: ExtensionStates): string[] {
    return Object.keys(states).filter((key) => states[key]);
}

/**
 * Whether the extension folder `folder` takes part in the project: it does while any registry entry that owns it is
 * on. A folder no entry owns (an extension of the project itself that was never registered) and a missing registry
 * leave it on, so enforcing `enabled` never switches off something that was not registered.
 */
export function isExtensionFolderEnabled(registry: ExtensionRegistry | undefined, folder: string): boolean {
    const owners = Object.values(registry?.extensions ?? {}).filter((entry) => entry.folder === folder);
    return owners.length === 0 || owners.some(isExtensionEnabled);
}

/** The folders of `folders` that take part in the project, in their order. See `isExtensionFolderEnabled`. */
export function filterEnabledExtensionFolders(registry: ExtensionRegistry | undefined, folders: string[]): string[] {
    return folders.filter((folder) => isExtensionFolderEnabled(registry, folder));
}
