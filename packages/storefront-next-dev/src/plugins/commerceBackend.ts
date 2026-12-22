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
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { DepOptimizationOptions, Plugin } from 'vite';
import { stripBackendMarkers } from '../extensibility/backend-markers';
import {
    DEFAULT_COMMERCE_BACKEND,
    parseCommerceBackend,
    validateTemplateBackend,
    type CommerceBackend,
} from '../extensibility/commerce-backend';

/** Apply the same backend exceptions as project generation before Vite parses imports or JSX. */
export function commerceBackendPlugin(options: { backend?: CommerceBackend } = {}): Plugin {
    let root: string;
    let backend: CommerceBackend;
    const isProjectSource = (file: string) => {
        const local = relative(root, file);
        return (
            /\.tsx?$/.test(file) &&
            !local.startsWith('..') &&
            !isAbsolute(local) &&
            !local.split(/[\\/]/).includes('node_modules')
        );
    };
    const select = (source: string, file: string) => {
        const selected = stripBackendMarkers(source, backend, file);
        if (selected === null)
            throw new Error(`Cannot import ${file}: it is excluded from the ${backend.toUpperCase()} backend.`);
        return selected;
    };
    // Vite's dependency scanner reads source with esbuild, bypassing transform hooks.
    // Apply selection there too, before it resolves imports from excluded branches.
    const scanPlugin: NonNullable<NonNullable<DepOptimizationOptions['esbuildOptions']>['plugins']>[number] = {
        name: 'storefront-next:commerce-backend-scan',
        setup(build) {
            build.onLoad({ filter: /\.tsx?$/ }, ({ path: file }) => {
                if (!isProjectSource(file)) return;
                const source = readFileSync(file, 'utf8');
                if (!source.includes('@sfdc-backend-')) return;
                return {
                    contents: select(source, file),
                    loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
                    resolveDir: dirname(file),
                };
            });
        },
    };
    return {
        name: 'storefront-next:commerce-backend',
        enforce: 'pre',
        config() {
            return { optimizeDeps: { esbuildOptions: { plugins: [scanPlugin] } } };
        },
        configResolved(config) {
            // Expand Windows 8.3 aliases (e.g. RUNNER~1) to the same long paths Vite resolves for modules.
            root = realpathSync.native(config.root);
            const packagePath = resolve(root, 'package.json');
            const metadata = existsSync(packagePath)
                ? (JSON.parse(readFileSync(packagePath, 'utf8')).storefrontNext ?? {})
                : {};
            backend = parseCommerceBackend(options.backend ?? metadata.commerceBackend ?? DEFAULT_COMMERCE_BACKEND);
            if (metadata.commerceBackend !== undefined || metadata.supportedCommerceBackends !== undefined) {
                validateTemplateBackend(metadata, backend);
            }
        },
        transform: {
            order: 'pre',
            handler(source, id) {
                const file = id.split('?')[0];
                if (!isProjectSource(file) || !source.includes('@sfdc-backend-')) return;
                const selected = select(source, file);
                if (selected !== source) return { code: selected, map: null };
            },
        },
    };
}
