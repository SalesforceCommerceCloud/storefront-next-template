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
import type { CommerceBackend } from './commerce-backend';

export type ExtensionMeta = {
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

export default ExtensionConfig;
