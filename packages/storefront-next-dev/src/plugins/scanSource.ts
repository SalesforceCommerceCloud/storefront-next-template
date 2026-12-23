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
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DepOptimizationOptions, Plugin } from 'vite';

type EsbuildPlugin = NonNullable<NonNullable<DepOptimizationOptions['esbuildOptions']>['plugins']>[number];

/** What a Vite plugin exposes on `api` to change the source Vite's dependency scan reads. */
export interface ScanSourceApi {
    /** Returns the source the scan should read: the same selection the plugin's transform hook applies. */
    selectScanSource(source: string, file: string): string;
}

const NAME = 'storefront-next:scan-source';

/**
 * Vite's dependency scanner reads source with esbuild and skips transform hooks, so plugins that remove code in
 * `transform` must also remove it for the scan, or the scan follows imports the build never makes. esbuild gives each
 * file to the first `onLoad` callback that returns contents, so one callback has to apply every plugin's selection.
 * Each plugin that needs it adds this esbuild plugin; only the first copy acts, and it applies the `selectScanSource`
 * of every plugin in `getPlugins()`, in Vite plugin order (the order their transforms run in).
 */
export function scanSourcePlugin(getPlugins: () => readonly Plugin[] | undefined): EsbuildPlugin {
    const plugin: EsbuildPlugin = {
        name: NAME,
        setup(build) {
            if (build.initialOptions.plugins?.find((candidate) => candidate.name === NAME) !== plugin) return;
            // Only files on disk: a virtual module in another namespace belongs to the plugin that loads it.
            build.onLoad({ filter: /\.tsx?$/, namespace: 'file' }, ({ path: file }) => {
                if (file.split(/[\\/]/).includes('node_modules')) return;
                const selectors = (getPlugins() ?? [])
                    .map((candidate) => (candidate.api as Partial<ScanSourceApi> | undefined)?.selectScanSource)
                    .filter((select): select is ScanSourceApi['selectScanSource'] => typeof select === 'function');
                if (selectors.length === 0) return;
                const source = readFileSync(file, 'utf8');
                const selected = selectors.reduce((current, select) => select(current, file), source);
                // A returned source skips Vite's own scan loader, so an `import.meta.glob` in a trimmed file is not
                // expanded and its imports are found later, at the cost of one optimizer reload. Trimming still wins:
                // reading the file as is would follow the imports it trims and can fail the whole scan.
                if (selected === source) return;
                return { contents: selected, loader: file.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(file) };
            });
        },
    };
    return plugin;
}
