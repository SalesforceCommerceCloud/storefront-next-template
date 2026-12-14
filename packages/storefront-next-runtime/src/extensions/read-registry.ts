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
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExtensionRegistry } from './states';

/** File name of the registry inside the extensions directory. */
export const EXTENSION_REGISTRY_FILE = 'config.json';

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isMissing = (error: unknown): boolean => {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
};

const readFailure = (file: string, error: unknown): Error =>
    new Error(`[storefront-next-runtime] Failed to read ${file}.\n${(error as Error).message}`, { cause: error });

/** The registry flags a vertical can patch (`src/verticals/<name>/extensions/config.json`). */
const VERTICAL_FLAGS = ['enabled', 'defaultOn'] as const;

/** Where the registry of the vertical named by `VERTICAL` lives, whether or not the vertical has created it yet. */
function verticalRegistryPath(extensionsDirectory: string): string | undefined {
    const vertical = process.env.VERTICAL;
    if (!vertical) return undefined;
    return path.join(extensionsDirectory, '..', 'verticals', vertical, 'extensions', EXTENSION_REGISTRY_FILE);
}

/**
 * The registry file of the vertical named by `VERTICAL`, when `extensionsDirectory` belongs to the monorepo source
 * tree (`src/verticals` next to it) and the vertical has one of its own.
 */
function verticalRegistryFile(extensionsDirectory: string): string | undefined {
    const file = verticalRegistryPath(extensionsDirectory);
    return file && fsSync.existsSync(file) ? file : undefined;
}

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
export function getExtensionRegistryFiles(extensionsDirectory: string): string[] {
    const vertical = verticalRegistryPath(extensionsDirectory);
    return [path.join(extensionsDirectory, EXTENSION_REGISTRY_FILE), ...(vertical ? [vertical] : [])];
}

/**
 * Applies the flags of the vertical registry to the canonical one, the way the mirror merges them into a flat project:
 * only `enabled` and `defaultOn`, only for extensions the canonical registry has. Everything else in the vertical
 * registry is ignored here; the mirror rejects what it does not accept.
 */
function applyVerticalFlags(registry: ExtensionRegistry, vertical: ExtensionRegistry): ExtensionRegistry {
    const extensions = { ...registry.extensions };
    for (const [key, patch] of Object.entries(vertical.extensions)) {
        if (!(key in extensions)) continue;
        const flags = Object.fromEntries(
            VERTICAL_FLAGS.filter((flag) => patch[flag] !== undefined).map((flag) => [flag, patch[flag]])
        );
        extensions[key] = { ...extensions[key], ...flags };
    }
    return { ...registry, extensions };
}

/** The registry the reader returns: the vertical's flags applied, and every extension on in a Vitest run. */
function finalizeRegistry(registry: ExtensionRegistry, vertical: ExtensionRegistry | undefined): ExtensionRegistry {
    const patched = vertical ? applyVerticalFlags(registry, vertical) : registry;
    if (!process.env.VITEST) return patched;
    return {
        ...patched,
        extensions: Object.fromEntries(
            Object.entries(patched.extensions).map(([key, entry]) => [key, { ...entry, enabled: true }])
        ),
    };
}

function parseRegistry(content: string, file: string): ExtensionRegistry {
    const invalid = (detail: string, cause?: unknown): Error =>
        new Error(`[storefront-next-runtime] Invalid ${file}.\n${detail}`, { cause });
    let registry: unknown;
    try {
        registry = JSON.parse(content);
    } catch (error) {
        throw invalid((error as Error).message, error);
    }
    if (!isObject(registry)) throw invalid('It must contain a JSON object.');
    const { extensions = {}, required } = registry;
    if (!isObject(extensions)) throw invalid('`extensions` must be an object.');
    if (
        required !== undefined &&
        typeof required !== 'number' &&
        !(Array.isArray(required) && required.every((key) => typeof key === 'string'))
    ) {
        throw invalid('`required` must be a number or an array of extension keys.');
    }
    for (const [key, entry] of Object.entries(extensions)) {
        if (!isObject(entry)) throw invalid(`\`extensions.${key}\` must be an object.`);
        for (const flag of VERTICAL_FLAGS) {
            if (entry[flag] !== undefined && typeof entry[flag] !== 'boolean') {
                throw invalid(`\`extensions.${key}.${flag}\` must be a boolean.`);
            }
        }
        const { dependencies } = entry;
        if (
            dependencies !== undefined &&
            (!Array.isArray(dependencies) || dependencies.some((dependency) => typeof dependency !== 'string'))
        ) {
            throw invalid(`\`extensions.${key}.dependencies\` must be an array of extension keys.`);
        }
        const { folder } = entry;
        if (
            folder !== undefined &&
            (typeof folder !== 'string' || folder === '' || folder === '.' || folder === '..' || /[\\/]/.test(folder))
        ) {
            throw invalid(`\`extensions.${key}.folder\` must be the name of a single folder.`);
        }
    }
    return { ...registry, extensions } as ExtensionRegistry;
}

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
export async function readExtensionRegistry(extensionsDirectory: string): Promise<ExtensionRegistry | undefined> {
    const registry = await readRegistryFile(path.join(extensionsDirectory, EXTENSION_REGISTRY_FILE));
    if (!registry) return undefined;
    const file = verticalRegistryFile(extensionsDirectory);
    return finalizeRegistry(registry, file ? await readRegistryFile(file) : undefined);
}

/** Synchronous `readExtensionRegistry`, for build steps that cannot await. */
export function readExtensionRegistrySync(extensionsDirectory: string): ExtensionRegistry | undefined {
    const registry = readRegistryFileSync(path.join(extensionsDirectory, EXTENSION_REGISTRY_FILE));
    if (!registry) return undefined;
    const file = verticalRegistryFile(extensionsDirectory);
    return finalizeRegistry(registry, file ? readRegistryFileSync(file) : undefined);
}

async function readRegistryFile(file: string): Promise<ExtensionRegistry | undefined> {
    let content: string;
    try {
        content = await fs.readFile(file, 'utf8');
    } catch (error) {
        if (isMissing(error)) return undefined;
        throw readFailure(file, error);
    }
    return parseRegistry(content, file);
}

function readRegistryFileSync(file: string): ExtensionRegistry | undefined {
    let content: string;
    try {
        content = fsSync.readFileSync(file, 'utf8');
    } catch (error) {
        if (isMissing(error)) return undefined;
        throw readFailure(file, error);
    }
    return parseRegistry(content, file);
}
