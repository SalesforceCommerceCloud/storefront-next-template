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
import path from 'node:path';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import {
    EXTENSION_MARKER,
    getExtensionRegistryFiles,
    readExtensionRegistrySync,
    resolveExtensionStates,
    trimSource,
    type ExtensionStates,
} from '@salesforce/storefront-next-runtime/extensions';
import { aggregateExtensionConfig } from '../config/aggregate-extension-config';
import { aggregateProjectExtensionLocales } from '../i18n/aggregate-extension-locales';
import { assertConsistentExtensionStates } from '../extensibility/extension-states';
import type { ExtensionConfig } from '../extensibility/dependency-utils';
import { logger } from '../logger';
import { scanSourcePlugin, type ScanSourceApi } from './scanSource';

/**
 * Keeps disabled extensions out of the build. The registry (`src/extensions/config.json`) says which extensions are
 * enabled; for a disabled one the plugin applies the same marker rules `sfnext create-storefront` applies when it
 * trims a project (`@sfdc-extension-line`, `-block-start`/`-end`, `-file`), but to each module as the bundler loads
 * it, so a clone of the template needs no trim step. It fails the build when the enabled/disabled states contradict
 * each other (an enabled extension that needs a disabled one, or too few enabled extensions for the registry's
 * `required` field), and when a module carrying an `@sfdc-extension-file` marker of a disabled extension is still imported.
 *
 * Inactive when the project has no registry or every extension is enabled.
 *
 * Environment variables (read by `readExtensionRegistrySync`, which supplies the registry):
 * - `VERTICAL` (optional, e.g. `grocery`): in the monorepo source tree, the vertical whose registry flags apply; the dev
 *   server watches that vertical's registry as well.
 * - `VITEST` (set by Vitest, `true`): every extension reads as enabled, so no module is trimmed in a test run.
 */
export function extensionGatePlugin(): Plugin {
    let projectDirectory = '';
    let extensionsDirectory = '';
    let states: ExtensionStates = {};
    let hasDisabled = false;
    let loaded = false;
    let plugins: readonly Plugin[] | undefined;

    const loadStates = () => {
        loaded = true;
        const registry = readExtensionRegistrySync(extensionsDirectory);
        states = {};
        hasDisabled = false;
        if (!registry) return;
        assertConsistentExtensionStates(registry as unknown as ExtensionConfig);
        states = resolveExtensionStates(registry);
        hasDisabled = Object.values(states).some((enabled) => !enabled);
        if (hasDisabled) {
            const disabled = Object.keys(states).filter((key) => !states[key]);
            logger.debug(`Extensions kept out of the build: ${disabled.join(', ')}`);
        }
    };

    return {
        name: 'storefront-next:extension-gate',
        enforce: 'pre',
        // The dependency scan reads source with esbuild and skips `transform`, so it would otherwise follow the imports
        // of disabled extensions. It may run before `buildStart`, so it reads the registry itself when needed.
        api: {
            selectScanSource(source, file) {
                if (!loaded) loadStates();
                if (!hasDisabled || !source.includes(EXTENSION_MARKER)) return source;
                const trimmed = trimSource(source, states, file);
                // A module of a disabled extension that is still imported fails in `transform`; the scan reads it as is.
                return trimmed.removed ? source : trimmed.source;
            },
        } satisfies ScanSourceApi,
        config() {
            return { optimizeDeps: { esbuildOptions: { plugins: [scanSourcePlugin(() => plugins)] } } };
        },
        configResolved(config: ResolvedConfig) {
            plugins = config.plugins;
            loaded = false;
            projectDirectory = config.root;
            const sourceDirectory =
                config.resolve.alias.find((alias) => alias.find === '@')?.replacement ||
                path.resolve(config.root, 'src');
            extensionsDirectory = path.join(sourceDirectory, 'extensions');
        },
        buildStart() {
            loadStates();
        },
        configureServer(server: ViteDevServer) {
            // The states are read once per start, so a change to the registry takes effect with a restart. The barrels
            // of the extension locales and configs list the enabled extensions only, so they are regenerated first.
            const registryFiles = getExtensionRegistryFiles(extensionsDirectory);
            server.watcher.add(registryFiles);
            // The two barrels are independent files, so they are regenerated together and one failing does not skip the
            // other. A save often fires several events (an atomic save is an unlink and an add), so changes that arrive
            // while a regeneration runs are folded into one more pass: two passes never write the same files at once, and
            // the restart waits for the pass that saw the latest registry.
            let running: Promise<void> | undefined;
            let changedSinceStart = false;
            const regenerate = async () => {
                const results = await Promise.allSettled([
                    aggregateProjectExtensionLocales({ projectDirectory, silent: true }),
                    aggregateExtensionConfig({ projectDirectory, silent: true }),
                ]);
                for (const result of results) {
                    if (result.status === 'rejected') {
                        const { reason } = result;
                        logger.warn(
                            `Could not regenerate the extension locale and config barrels: ${reason instanceof Error ? reason.message : String(reason)}`
                        );
                    }
                }
            };
            const regenerateAndRestart = async () => {
                do {
                    changedSinceStart = false;
                    await regenerate();
                } while (changedSinceStart);
                await server.restart();
            };
            const onChange = (file: string) => {
                if (!registryFiles.includes(path.resolve(file))) return;
                logger.debug(`🔁 Extension registry changed: ${file}`);
                changedSinceStart = true;
                running ??= regenerateAndRestart().finally(() => {
                    running = undefined;
                });
            };
            server.watcher.on('add', onChange);
            server.watcher.on('change', onChange);
            server.watcher.on('unlink', onChange);
        },
        transform(code: string, id: string) {
            if (!hasDisabled || id.startsWith('\0') || id.includes('/node_modules/')) return null;
            if (!code.includes(EXTENSION_MARKER)) return null;

            const file = id.split('?')[0];
            const trimmed = trimSource(code, states, file, {
                preserveLines: true,
                warn: (message) => logger.warn(message),
            });
            if (trimmed.removed) {
                this.error(
                    `${file} belongs to the disabled extension ${trimmed.extension}, but the build still imports it. ` +
                        `Guard the import with an @sfdc-extension marker, or enable ${trimmed.extension} in src/extensions/config.json.`
                );
            }
            // Removed lines stay as empty lines, so the line numbers of the rest are the ones the source maps know.
            return trimmed.source === code ? null : { code: trimmed.source, map: null };
        },
    };
}
