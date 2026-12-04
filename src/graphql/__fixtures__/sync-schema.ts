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
/**
 * Runs the SDK's schema sync in a child process, like the build does. Vite's module runner needs esbuild, which cannot
 * run in the jsdom test environment.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const TEMPLATE_ROOT = resolve(import.meta.dirname, '../../..');

/**
 * Compares the schema module's printed SDL with the file and writes nothing.
 * @returns Whether the file is missing or differs.
 */
export function syncSchemaInChild(options: { module: string; file: string }): boolean {
    const script = `
        import { syncSchemaFile } from '@salesforce/storefront-next-dev/graphql';
        const root = ${JSON.stringify(TEMPLATE_ROOT)};
        const { written } = await syncSchemaFile({
            root,
            module: ${JSON.stringify(options.module)},
            file: ${JSON.stringify(options.file)},
            check: true,
            alias: [{ find: '@', replacement: root + '/src' }],
        });
        console.log(JSON.stringify({ written }));
    `;
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: TEMPLATE_ROOT,
        encoding: 'utf8',
    });
    return (JSON.parse(output.trim().split('\n').pop() as string) as { written: boolean }).written;
}
