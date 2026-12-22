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
import { spawnSync } from 'node:child_process';
import { Runtime } from '@salesforce/storefront-next-runtime/runtime';
import { assertVercelInitialized } from './init';

/**
 * Environment for Vercel builds started by the CLI: selects the Vercel runtime for `getRuntime()`.
 * `RUNTIME_TARGET` makes the selection explicit; `VERCEL` is what Vercel's own builds set.
 */
export function vercelBuildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    return { ...base, RUNTIME_TARGET: Runtime.VERCEL, VERCEL: '1' };
}

/**
 * Run the `vercel` CLI in the project directory with the Vercel runtime selected.
 *
 * @param options.cwd - Run in this directory instead of the project directory (the project is still checked)
 * @throws When the project has not been initialized, `vercel` is not installed, or the command fails
 */
export function runVercelCli(projectDirectory: string, args: string[], options: { cwd?: string } = {}): void {
    // Fails fast with the `sfnext vercel init` hint instead of failing inside the build.
    assertVercelInitialized(projectDirectory);

    const result = spawnSync('vercel', args, {
        cwd: options.cwd ?? projectDirectory,
        stdio: 'inherit',
        env: vercelBuildEnv(),
    });
    if (result.error) {
        throw new Error(`Could not run the Vercel CLI (${result.error.message}). Install it with \`npm i -g vercel\`.`);
    }
    if (result.status !== 0) {
        throw new Error(`\`vercel ${args.join(' ')}\` exited with code ${result.status}`);
    }
}
