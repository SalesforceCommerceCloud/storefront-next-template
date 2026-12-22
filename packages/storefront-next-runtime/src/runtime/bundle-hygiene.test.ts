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

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `runtime/` and `scapi-client/` ship in MRT and browser bundles, which cannot resolve
 * `node:async_hooks` or `cloudflare:workers`. They must reach the Cloudflare layer only through
 * type-only imports or the dependency-free `cloudflare-wire` slot.
 */
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..');

function listSources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return listSources(full);
        return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
    });
}

const files = [...listSources(join(srcDir, 'runtime')), ...listSources(join(srcDir, 'scapi-client'))];

/** Import/export-from specifiers, excluding `import type` / `export type` statements. */
function runtimeImportSpecifiers(source: string): string[] {
    const specifiers: string[] = [];
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const pattern = /(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
    for (const match of code.matchAll(pattern)) {
        if (!match[1]) specifiers.push(match[2]);
    }
    return specifiers;
}

describe('bundle hygiene', () => {
    it('finds source files to check', () => {
        expect(files.length).toBeGreaterThan(0);
    });

    it.each(
        files.map((f) => [f.slice(srcDir.length + 1), f])
    )('%s has no Node/Cloudflare-only runtime imports', (_name, file) => {
        const forbidden = runtimeImportSpecifiers(readFileSync(file, 'utf8')).filter(
            (spec) =>
                spec === 'node:async_hooks' ||
                spec === 'cloudflare:workers' ||
                /(^|\/)cloudflare\/(registry|index)(\.[jt]s)?$/.test(spec) ||
                (/^(\.\.\/)+cloudflare\//.test(spec) && !/(^|\/)cloudflare\/types(\.[jt]s)?$/.test(spec))
        );
        expect(forbidden).toEqual([]);
    });

    it('the import scanner ignores type-only imports and flags value imports', () => {
        expect(runtimeImportSpecifiers("import type { A } from '../cloudflare/types';")).toEqual([]);
        expect(runtimeImportSpecifiers("import { a } from '../cloudflare/registry';")).toEqual([
            '../cloudflare/registry',
        ]);
        expect(runtimeImportSpecifiers("import 'node:async_hooks';")).toEqual(['node:async_hooks']);
    });
});
