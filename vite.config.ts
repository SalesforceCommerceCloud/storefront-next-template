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
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { commerceBackendPlugin } from '@salesforce/storefront-next-dev';
import tailwindcss from '@tailwindcss/vite';
import tsconfigPaths from 'vite-tsconfig-paths';
import devtoolsJson from 'vite-plugin-devtools-json';

import { envValidation } from './vite-plugins/env-validation';
import { localeFallback } from './vite-plugins/locale-fallback';
import { reactRouter } from './vite-plugins/react-router';
import { storefrontNext } from './vite-plugins/storefront-next';
import { serverOnlyConfigGuard } from './vite-plugins/server-only-config-guard';
import { bundlesize } from './vite-plugins/bundlesize';
import { createClientManualChunks } from './vite-plugins/client-chunks';
import { bundleVisualizer } from './vite-plugins/bundle-visualizer';
import { hybridProxy } from './vite-plugins/hybrid-proxy';
import { mrtConfig } from './vite-plugins/mrt-config';
import { themeBreakpoints } from './vite-plugins/theme-breakpoints';
import { resolveCommerceBackend } from './vite-plugins/commerce-backend';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @see {@link https://vite.dev/config/} */
export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, __dirname, 'PUBLIC');

    return {
        envPrefix: ['VITE_', 'PUBLIC_', 'PUBLIC__'],
        define: {
            __DEV__: `${mode !== 'production'}`,
            __TEST__: `${mode === 'test'}`,
        },
        build: {
            sourcemap: true,
            rollupOptions: {
                external: ['_local'],
            },
        },
        environments: {
            client: {
                build: {
                    // Emit maps for diagnostics without adding sourceMappingURL bytes to every browser chunk.
                    sourcemap: 'hidden',
                    rollupOptions: {
                        output: {
                            // Keep gallery implementation modules at this boundary. Let Rollup place their dependencies
                            // with other consumers rather than pulling them all into image-gallery.
                            onlyExplicitManualChunks: true,
                            // Child product cards load their gallery after the card shell. Without an explicit boundary,
                            // Rollup hoists ImageGallery into the shared child-products chunk because the PDP also imports
                            // it. Keep that interaction code in its own shared chunk so the child-products shell stays
                            // within its budget while PDP consumers retain the same gallery implementation.
                            manualChunks: createClientManualChunks(__dirname, { inlineUi: true }),
                        },
                    },
                },
            },
        },
        resolve: {
            alias: {
                '@/config/server': resolve(__dirname, process.env.SFNEXT_CONFIG_ENTRY ?? './config.server.ts'),
                '@': resolve(__dirname, './src'),
                '@fonts': '/fonts',
            },
        },
        plugins: [
            commerceBackendPlugin({ backend: resolveCommerceBackend(__dirname) }),
            envValidation(env, mode),
            localeFallback(),
            reactRouter(mode),
            tailwindcss(),
            tsconfigPaths(),
            devtoolsJson(),
            storefrontNext(),
            serverOnlyConfigGuard(),
            bundlesize(),
            bundleVisualizer(),
            hybridProxy({ mode, env }),
            mrtConfig(),
            themeBreakpoints({ entry: resolve(__dirname, './src/theme/index.css') }),
        ],
    };
});
