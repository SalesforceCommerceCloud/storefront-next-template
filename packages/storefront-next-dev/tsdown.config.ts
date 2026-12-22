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
import { globSync } from 'node:fs';
import { defineConfig } from 'tsdown';

// Site audit rule scripts, imported by `audit prepare` at runtime from beside their rule Markdown.
const auditRuleScripts = Object.fromEntries(
    globSync('src/audit/catalog/categories/*/rules/*.ts', { exclude: ['**/*.test.ts'] }).map((file) => [
        file.replace(/^src[\\/]/, '').replace(/\.ts$/, ''),
        file,
    ])
);
// The catalog Markdown and the rule-evaluation contract, read at runtime.
const auditMarkdown = globSync(['src/audit/catalog/**/*.md', 'src/audit/instructions/*.md']).map((file) => ({
    from: file,
    to: file.replace(/^src/, 'dist'),
}));

/**
 * Build configurations for @salesforce/storefront-next-dev:
 * 1. Vite plugin (main entry) - imported from vite.config.ts
 * 2. React Router Scripts - exported for use in react-router apps
 * 3. MRT SSR server - bundles express server and AWS lambda handler
 * 4. React Router preset config - exported for use in react-router.config.ts
 * 5. Cartridge services API - programmatic API for cartridge management
 * 6. CLI - command-line tool for deployment and extension management
 * 7a. Server entry composition - platform server entry wrapper (Node.js)
 * 7b. Client entry composition - platform client entry wrapper (browser)
 */
export default defineConfig([
    // 1. Main Vite plugin entry (default export)
    {
        entry: {
            index: 'src/index.ts',
            // The public GraphQL build-time subpath exports (the only entries that load `graphql`): the generator and
            // Vite plugin, the Codegen preset, and the Codegen loader (its own file so a string `loader` specifier
            // resolves to it). They build with the main entry, so its on-demand `import()` of the generator resolves
            // to the `graphql/index` entry instead of a second copy.
            'graphql/index': 'src/graphql/index.ts',
            'graphql/codegen': 'src/graphql/codegen.ts',
            'graphql/codegen-loader': 'src/graphql/codegen-loader.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist',
        clean: true,
        // Don't bundle dependencies - they should be installed by consumers
        external: [/node_modules/],
        // Shared chunks go in their own directory (the CLI build writes a differently shaped `dist/logger.js` and the
        // last writer would win). A chunk that holds GraphQL sources goes under `graphql/`: it imports `graphql`, and
        // consumers that inline the GraphQL packages in tests select them by a `graphql/` path segment, so every
        // file that imports `graphql` must stay on such a path to share one `graphql` instance.
        outputOptions: {
            chunkFileNames: (chunk) =>
                chunk.moduleIds.some((id) => /[\\/]src[\\/]graphql[\\/]/.test(id))
                    ? 'graphql/chunks/[name].js'
                    : 'chunks/[name].js',
        },
        hash: false,
    },
    // Backend selection for template authoring and flattening tools.
    {
        entry: { index: 'src/commerce-backend.ts' },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist/commerce-backend',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 1b. Public logger subpath export
    {
        entry: {
            index: 'src/logger.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist/logger',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 1c. Focused MRT helpers, isolated from CLI shared chunks.
    {
        entry: {
            index: 'src/mrt/config.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist/mrt/config',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 2. React Router Scripts component
    {
        entry: {
            Scripts: 'src/react-router/Scripts.tsx',
        },
        platform: 'neutral',
        format: ['esm'],
        dts: true,
        outDir: 'dist/react-router',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 3a. MRT SSR server build
    {
        entry: {
            ssr: 'src/mrt/ssr.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        outExtensions: () => {
            return {
                js: '.mjs',
                dts: '.d.ts',
            };
        },
        // We use a custom chunk file name so we can identify our own shared chunks
        // vs customer's chunks.
        outputOptions: {
            chunkFileNames: 'sfnext-server-[name]-[hash].mjs',
        },
        dts: true,
        outDir: 'dist/mrt',
        // This is the react-router server build entry point, it is created from the user land when running `vite build`
        // it is a relative path from within the build directory
        external: ['./server/index.js', 'vite'],
        noExternal: [/.*/],
        clean: false,
        hash: false,
        minify: true,
        sourcemap: true,
    },
    // 3b. MRT streamingHandler build
    {
        entry: {
            streamingHandler: 'src/mrt/streamingHandler.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        outExtensions: () => {
            return {
                js: '.mjs',
                dts: '.d.ts',
            };
        },
        // We use a custom chunk file name so we can identify our own shared chunks
        // vs customer's chunks.
        outputOptions: {
            chunkFileNames: 'sfnext-server-[name]-[hash].mjs',
        },
        dts: true,
        outDir: 'dist/mrt',
        // This is the react-router server build entry point, it is created from the user land when running `vite build`
        // it is a relative path from within the build directory
        external: ['./server/index.js', 'vite'],
        noExternal: [/.*/],
        clean: false,
        hash: false,
        minify: true,
        sourcemap: true,
    },
    // 4. React Router preset config
    {
        entry: {
            'react-router.config': 'src/configs/react-router.config.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist/configs',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 5. Cartridge services API
    {
        entry: {
            index: 'src/cartridge-services/index.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist/cartridge-services',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 6. oclif commands build
    {
        entry: {
            // Top-level commands
            'commands/create-storefront': 'src/commands/create-storefront.ts',
            'commands/create-instructions': 'src/commands/create-instructions.ts',
            'commands/dev': 'src/commands/dev.ts',
            'commands/preview': 'src/commands/preview.ts',
            'commands/prepare-local': 'src/commands/prepare-local.ts',
            // Legacy CLI commands (root level)
            'commands/push': 'src/commands/push.ts',
            'commands/create-bundle': 'src/commands/create-bundle.ts',
            'commands/generate-cartridge': 'src/commands/generate-cartridge.ts',
            'commands/deploy-cartridge': 'src/commands/deploy-cartridge.ts',
            'commands/validate-cartridge': 'src/commands/validate-cartridge.ts',
            // Config commands
            'commands/config/inspect': 'src/commands/config/inspect.ts',
            'commands/config/aggregate-extensions': 'src/commands/config/aggregate-extensions.ts',
            // Extensions commands
            'commands/extensions/list': 'src/commands/extensions/list.ts',
            'commands/extensions/install': 'src/commands/extensions/install.ts',
            'commands/extensions/remove': 'src/commands/extensions/remove.ts',
            'commands/extensions/create': 'src/commands/extensions/create.ts',
            // SCAPI custom client commands
            'commands/scapi/add': 'src/commands/scapi/add.ts',
            'commands/scapi/available': 'src/commands/scapi/available.ts',
            'commands/scapi/list': 'src/commands/scapi/list.ts',
            'commands/scapi/remove': 'src/commands/scapi/remove.ts',
            // Vercel commands
            'commands/vercel/init': 'src/commands/vercel/init.ts',
            'commands/vercel/build': 'src/commands/vercel/build.ts',
            'commands/vercel/push': 'src/commands/vercel/push.ts',
            // Locales commands
            'commands/locales/aggregate-extensions': 'src/commands/locales/aggregate-extensions.ts',
            // Cloudflare commands (customer-facing)
            'commands/cloudflare/dev': 'src/commands/cloudflare/dev.ts',
            'commands/cloudflare/push': 'src/commands/cloudflare/push.ts',
            'commands/cloudflare/status': 'src/commands/cloudflare/status.ts',
            'commands/cloudflare/versions': 'src/commands/cloudflare/versions.ts',
            'commands/cloudflare/activate': 'src/commands/cloudflare/activate.ts',
            'commands/cloudflare/rollback': 'src/commands/cloudflare/rollback.ts',
            'commands/cloudflare/prune': 'src/commands/cloudflare/prune.ts',
            // GraphQL commands
            'commands/graphql/generate': 'src/commands/graphql/generate.ts',
            'commands/graphql/schema-approve': 'src/commands/graphql/schema-approve.ts',
            'commands/graphql/schema-diff': 'src/commands/graphql/schema-diff.ts',
            // Site audit commands
            'commands/audit/prepare': 'src/commands/audit/prepare.ts',
            'commands/audit/finalize': 'src/commands/audit/finalize.ts',
            'commands/audit/serve': 'src/commands/audit/serve.ts',
            'commands/audit/progress': 'src/commands/audit/progress.ts',
            'commands/audit/catalog': 'src/commands/audit/catalog.ts',
            'commands/audit/export': 'src/commands/audit/export.ts',
            ...auditRuleScripts,
            // oclif hooks
            'hooks/init': 'src/hooks/init.ts',
            'hooks/operation-lifecycle': 'src/hooks/operation-lifecycle.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        minify: false,
        dts: false,
        outDir: 'dist',
        copy: [
            {
                from: 'src/extensibility/templates',
                to: 'dist/extensibility/templates',
            },
            ...auditMarkdown,
        ],
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 7a. Server entry composition (runs in Node.js)
    {
        entry: {
            server: 'src/entry/server.ts',
        },
        platform: 'node',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist/entry',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 7b. Client entry composition (runs in the browser)
    {
        entry: {
            client: 'src/entry/client.ts',
        },
        platform: 'browser',
        format: ['esm'],
        dts: true,
        outDir: 'dist/entry',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 7c. Web-standard default server entry ( renderToReadableStream).
    //     Used by `platformEntryPlugin({ defaultServerEntry: ... })` when
    //     the customer hasn't ejected `app/entry.server.tsx`. `platform:
    //     'neutral'` so `react-dom/server` resolves through the customer's
    //     Vite graph (which aliases it to `react-dom/server.edge`); never
    //     bundle a concrete server impl into the SDK output.
    {
        entry: {
            'server.cloudflare': 'src/runtimes/cloudflare/server.cloudflare.tsx',
        },
        platform: 'neutral',
        format: ['esm'],
        dts: true,
        outDir: 'dist/entry',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 8. Cloudflare worker entries — bundled into the customer's user worker
    //    via the Cloudflare config `main`. The default-entry references
    //    `virtual:react-router/server-build` which the customer's Vite
    //    plugin resolves; createCloudflareWorker is the factory customers can
    //    import to author their own Cloudflare entry module.
    {
        entry: {
            createCloudflareWorker: 'src/runtimes/cloudflare/worker/createCloudflareWorker.ts',
            'default-entry': 'src/runtimes/cloudflare/worker/default-entry.ts',
            index: 'src/runtimes/cloudflare/worker/index.ts',
        },
        platform: 'neutral',
        format: ['esm'],
        dts: true,
        outDir: 'dist/cloudflare/worker',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // 9. Browser-side stubs aliased into the customer's client bundle
    //    by the Cloudflare Vite plugin. Currently just a `node:async_hooks`
    //    stub so the SDK's static `import 'node:async_hooks'` (used by
    //    the Cloudflare-context registry) doesn't leak the bare specifier
    //    into the browser, where it triggers NAME_NOT_RESOLVED on
    //    fetch.
    {
        entry: {
            'async-hooks': 'src/runtimes/cloudflare/browser-stubs/async-hooks.ts',
        },
        platform: 'browser',
        format: ['esm'],
        dts: true,
        outDir: 'dist/cloudflare/browser-stubs',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
]);
