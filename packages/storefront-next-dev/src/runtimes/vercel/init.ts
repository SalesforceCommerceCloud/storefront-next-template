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
import fs from 'fs-extra';
import path from 'node:path';

/** Vercel project config file created by `sfnext vercel init`. */
export const VERCEL_CONFIG_FILE = 'vercel.json';

/** Rewrite source mapping the MRT-style asset URL onto Vercel's static output. */
export const BUNDLE_REWRITE_SOURCE = '/mobify/bundle/:id/client/:path*';

/** Entries `sfnext vercel init` adds to `.gitignore`. */
export const VERCEL_GITIGNORE_ENTRIES = ['.vercel', '.env.local'] as const;

/**
 * The `vercel.json` Storefront Next needs: React Router framework, the asset-URL rewrite that
 * matches the build's `base`, and immutable caching for hashed assets.
 */
export function createVercelConfig(): Record<string, unknown> {
    return {
        $schema: 'https://openapi.vercel.sh/vercel.json',
        framework: 'react-router',
        installCommand: 'pnpm install',
        buildCommand: 'pnpm build',
        rewrites: [{ source: BUNDLE_REWRITE_SOURCE, destination: '/:path*' }],
        headers: [
            {
                source: '/assets/(.*)',
                headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
            },
        ],
    };
}

/** Why `vercel.json` is not usable, or `undefined` when `sfnext vercel init` has been run. */
export function getVercelInitProblem(projectDirectory: string): string | undefined {
    const file = path.resolve(projectDirectory, VERCEL_CONFIG_FILE);
    if (!fs.existsSync(file)) {
        return `${VERCEL_CONFIG_FILE} not found in ${projectDirectory}`;
    }

    let config: { framework?: unknown; rewrites?: Array<{ source?: unknown }> };
    try {
        config = fs.readJsonSync(file);
    } catch {
        return `${VERCEL_CONFIG_FILE} is not valid JSON`;
    }

    if (config.framework !== 'react-router') {
        return `${VERCEL_CONFIG_FILE} does not set "framework": "react-router"`;
    }
    if (!Array.isArray(config.rewrites) || !config.rewrites.some((r) => r?.source === BUNDLE_REWRITE_SOURCE)) {
        return `${VERCEL_CONFIG_FILE} is missing the ${BUNDLE_REWRITE_SOURCE} rewrite`;
    }
    return undefined;
}

/**
 * Verify that `sfnext vercel init` has been run.
 *
 * @throws With instructions to run `sfnext vercel init` when `vercel.json` is missing or unusable
 */
export function assertVercelInitialized(projectDirectory: string): void {
    const problem = getVercelInitProblem(projectDirectory);
    if (problem) {
        throw new Error(
            `[storefront-next] Building for Vercel, but the project is not initialized: ${problem}. ` +
                'Run `sfnext vercel init` and commit the result.'
        );
    }
}

export interface InitVercelResult {
    /** `vercel.json` was written. */
    configWritten: boolean;
    /** Entries added to `.gitignore`. */
    gitignoreAdded: string[];
}

/**
 * Prepare a project for Vercel: write `vercel.json` and ignore local Vercel files.
 * An already-initialized project is left unchanged.
 *
 * @param options.projectDirectory - Project root
 * @param options.force - Overwrite an existing `vercel.json` that is not a valid Storefront Next config
 * @throws When `vercel.json` exists but is not a valid Storefront Next config and `force` is not set
 */
export function initVercel(options: { projectDirectory: string; force?: boolean }): InitVercelResult {
    const { projectDirectory, force = false } = options;
    const file = path.resolve(projectDirectory, VERCEL_CONFIG_FILE);

    let configWritten = false;
    if (getVercelInitProblem(projectDirectory) !== undefined) {
        if (fs.existsSync(file) && !force) {
            throw new Error(
                `${VERCEL_CONFIG_FILE} already exists and is not a Storefront Next config. ` +
                    'Merge the settings by hand or re-run with --force to overwrite it.'
            );
        }
        fs.writeJsonSync(file, createVercelConfig(), { spaces: 4 });
        configWritten = true;
    }

    const gitignore = path.resolve(projectDirectory, '.gitignore');
    const current = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf-8') : '';
    const present = new Set(current.split(/\r?\n/).map((line) => line.trim()));
    const gitignoreAdded = VERCEL_GITIGNORE_ENTRIES.filter((entry) => !present.has(entry));
    if (gitignoreAdded.length > 0) {
        const prefix = current === '' || current.endsWith('\n') ? '' : '\n';
        fs.writeFileSync(gitignore, `${current}${prefix}${gitignoreAdded.join('\n')}\n`);
    }

    return { configWritten, gitignoreAdded };
}
