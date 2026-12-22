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

import fs from 'node:fs';
import path from 'node:path';
import { readExtensionRegistrySync } from './read-registry';
import { resolveExtensionStates } from './states';
import { EXTENSION_MARKER, trimSource } from './trim-source';

/** The part of a jiti instance this module needs. */
export interface ExtensionImporter {
    import(id: string): Promise<unknown>;
    evalModule(source: string, options?: { filename?: string; ext?: string; async?: boolean }): unknown;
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
export async function importWithExtensionStates(
    importer: ExtensionImporter,
    file: string,
    projectDirectory: string
): Promise<unknown> {
    const registry = readExtensionRegistrySync(path.join(projectDirectory, 'src', 'extensions'));
    const states = registry ? resolveExtensionStates(registry) : {};
    if (!Object.values(states).includes(false)) return importer.import(file);

    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes(EXTENSION_MARKER)) return importer.import(file);

    const trimmed = trimSource(source, states, file);
    if (trimmed.removed) {
        throw new Error(`[storefront-next-runtime] ${file} belongs to the disabled extension ${trimmed.extension}.`);
    }
    return importer.evalModule(trimmed.source, { filename: file, ext: path.extname(file), async: true });
}
