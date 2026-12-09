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
import { Runtime } from '@salesforce/storefront-next-runtime/runtime';
import { assertVercelInitialized } from './runtimes/vercel/init';

const RUNTIME_IDS: readonly string[] = Object.values(Runtime);

/**
 * Determine the runtime target the current process builds for.
 *
 * Three inputs can select a runtime: the explicit `runtime` argument, `RUNTIME_TARGET` and `VERCEL`.
 * Any of them may be set, but every one that is set must name the same runtime; otherwise this
 * throws instead of silently letting one win (for example, a `runtime: 'mrt'` left in
 * `vite.config.ts` on a Vercel build). When none is set, the runtime is `Runtime.MRT`.
 *
 * Environment variables:
 * - `RUNTIME_TARGET` - (Optional) Explicit runtime id: `mrt`, `cloudflare` or `vercel`. Any other
 *   non-blank value throws. Set automatically by `sfnext cloudflare dev|push` and
 *   `sfnext vercel build|push`. Example: `RUNTIME_TARGET=vercel`
 * - `VERCEL` - (Optional) Set to `1` by the Vercel platform on its builds; set it yourself for
 *   local Vercel builds. Any non-empty value other than `0`/`false` selects Vercel. Example: `VERCEL=1`
 *
 * @param env - Environment to read (defaults to `process.env`)
 * @param runtime - Explicit runtime (the `runtime` option of `storefrontNextTargets`)
 * @returns The selected runtime id; `Runtime.MRT` when nothing selects another one.
 * @throws When the explicit runtime or `RUNTIME_TARGET` is an unknown value, or when the inputs
 *   that are set name different runtimes
 */
export function detectRuntime(env: NodeJS.ProcessEnv = process.env, runtime?: Runtime): Runtime {
    const selections: { source: string; runtime: Runtime }[] = [];

    const explicitSources: [source: string, raw: string | undefined][] = [
        ['`runtime` option', runtime],
        ['RUNTIME_TARGET', env.RUNTIME_TARGET],
    ];
    for (const [source, raw] of explicitSources) {
        const id = raw?.trim().toLowerCase();
        if (!id) continue;
        if (!RUNTIME_IDS.includes(id)) {
            throw new Error(
                `Unknown runtime target "${raw}" (from ${source}). Expected one of: ${RUNTIME_IDS.join(', ')}.`
            );
        }
        selections.push({ source: `${source} = "${raw}"`, runtime: id as Runtime });
    }

    const vercel = env.VERCEL?.trim().toLowerCase();
    if (vercel && vercel !== '0' && vercel !== 'false') {
        selections.push({ source: `VERCEL = "${env.VERCEL}"`, runtime: Runtime.VERCEL });
    }

    const selected = new Set(selections.map((selection) => selection.runtime));
    if (selected.size > 1) {
        const described = selections.map((selection) => `${selection.source} (${selection.runtime})`).join(', ');
        throw new Error(
            `Conflicting runtime targets: ${described}. ` +
                'Set only one of the `runtime` option, RUNTIME_TARGET and VERCEL, or make them name the same runtime.'
        );
    }

    return selections[0]?.runtime ?? Runtime.MRT;
}

/**
 * Resolve the runtime target for the current process and verify it is ready to build.
 *
 * For `Runtime.VERCEL` this checks that `sfnext vercel init` has been run in `projectDirectory`
 * (a valid `vercel.json` is present) and throws otherwise. Other runtimes need no setup here.
 *
 * See {@link detectRuntime} for the inputs that select the runtime and how conflicts are handled.
 *
 * @param projectDirectory - Project root holding `vercel.json` (defaults to `process.cwd()`)
 * @param env - Environment to read (defaults to `process.env`)
 * @param runtime - Explicit runtime (the `runtime` option of `storefrontNextTargets`)
 * @throws When the runtime is unknown or the inputs conflict, or it is `VERCEL` and
 *   `sfnext vercel init` has not been run
 */
export function getRuntime(
    projectDirectory: string = process.cwd(),
    env: NodeJS.ProcessEnv = process.env,
    runtime?: Runtime
): Runtime {
    const selected = detectRuntime(env, runtime);
    if (selected === Runtime.VERCEL) {
        assertVercelInitialized(projectDirectory);
    }
    return selected;
}
