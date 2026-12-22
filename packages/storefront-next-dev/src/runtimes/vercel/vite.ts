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
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Preset } from '@react-router/dev/config';
import type { Plugin } from 'vite';

/**
 * Vite plugin for building the Vercel runtime target. Replaces the Managed Runtime bundle plugins.
 *
 * - Sets Vite's `base` to `/mobify/bundle/<BUNDLE_ID>/client/` for builds. The client's `window._BUNDLE_PATH`
 *   (injected by the patched `Scripts`) uses the same prefix; without a matching `base` the HTML references
 *   `/assets/x.js` while chunks import the prefixed URL, so each module loads twice (two React copies).
 *   `vercel.json` rewrites the prefix back onto the static output.
 * - Bundles all server dependencies in the SSR build environments. The Vercel preset's `serverBundles` builds the
 *   server in `ssrBundle_*` environments, which miss the `ssr` environment's `noExternal`; the CJS server build
 *   would then `require()` ESM-only SDK subpaths (ERR_PACKAGE_PATH_NOT_EXPORTED).
 * - Writes `{"type":"commonjs"}` as `package.json` next to the CommonJS server entry (`index.js`). The project's
 *   `package.json` has `"type": "module"`, so without it Node loads the entry as ESM and the function crashes with
 *   "exports is not defined in ES module scope".
 *
 * Environment variables:
 * - `BUNDLE_ID` — (Optional) Bundle identifier used in the asset path; must be identical at build and runtime.
 *   Defaults to `local`, which is also the runtime default. Example: `BUNDLE_ID=vercel`
 */
export function vercelPlugin(): Plugin {
    return {
        name: 'storefront-next:vercel',
        apply: 'build',
        config() {
            return { base: `/mobify/bundle/${process.env.BUNDLE_ID || 'local'}/client/` };
        },
        configEnvironment(name) {
            if (name === 'ssr' || name.startsWith('ssrBundle_')) {
                return {
                    resolve: { noExternal: true },
                    build: { rollupOptions: { output: { interop: 'auto' } } },
                };
            }
        },
        writeBundle(options) {
            const environment = this.environment?.name;
            if (options.format !== 'cjs' || !options.dir) {
                return;
            }
            if (environment === 'ssr' || environment?.startsWith('ssrBundle_')) {
                fs.writeFileSync(path.join(options.dir, 'package.json'), '{"type":"commonjs"}\n');
            }
        },
    };
}

/**
 * Load `vercelPreset()` from `@vercel/react-router`, an optional peer dependency resolved from the project.
 * Loaded synchronously (`require` of an ES module) because React Router presets are built synchronously.
 *
 * @param projectDirectory - Project root to resolve the package from
 * @throws When `@vercel/react-router` is not installed in the project
 */
export function loadVercelPreset(projectDirectory: string = process.cwd()): Preset {
    const projectRequire = createRequire(path.join(projectDirectory, 'package.json'));
    let mod: { vercelPreset: () => Preset };
    try {
        mod = projectRequire('@vercel/react-router/vite');
    } catch (error) {
        throw new Error(
            '[storefront-next] Building for Vercel requires `@vercel/react-router`. ' +
                'Install it in your project: `pnpm add @vercel/react-router`.',
            { cause: error }
        );
    }
    return mod.vercelPreset();
}
