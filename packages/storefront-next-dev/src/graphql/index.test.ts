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
// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { graphqlOperationsPlugin } from '../plugins/graphqlOperations';
import { generateGraphqlOperations } from './generate';
import { syncSchemaFile } from './sync-schema';

describe('graphql subpath entry', () => {
    it('exports exactly the public surface', async () => {
        const entry = await import('./index');
        expect(Object.keys(entry).sort()).toEqual([
            'generateGraphqlOperations',
            'graphqlOperationsPlugin',
            'syncSchemaFile',
        ]);
    });

    it('re-exports the generator and the Vite plugin', async () => {
        const entry = await import('./index');
        expect(entry.generateGraphqlOperations).toBe(generateGraphqlOperations);
        expect(entry.syncSchemaFile).toBe(syncSchemaFile);
        expect(entry.graphqlOperationsPlugin).toBe(graphqlOperationsPlugin);
    });
});

/**
 * The main entry must stay free of `graphql`, so projects without the GraphQL feature never need the package. Walks the
 * static import graph of `src/index.ts`, the CLI commands, the hooks and the entries that ship to the server; only
 * `src/graphql/` and `src/plugins/graphqlOperations.ts` (the `./graphql` subpath) may load it. Type-only imports are
 * erased and a dynamic `import()` loads on demand, so the walk follows neither; this is how
 * `src/plugins/graphqlOperationsLoader.ts` reaches the subpath from the main entry.
 */
describe('entry boundary', () => {
    const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const graphqlDirectory = join(srcRoot, 'graphql');
    const graphqlPlugin = join(srcRoot, 'plugins', 'graphqlOperations.ts');
    const SOURCE_EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx'];
    const GRAPHQL_PACKAGE = /^graphql(\/|$)|^@graphql-tools\//;

    const importsOf = (source: string) =>
        [...source.matchAll(/(?:\bfrom|\bimport\(|\bimport|\brequire\()\s*['"]([^'"]+)['"]/g)].map(
            (m) => m[1] as string
        );

    /** The imports that load a module when the file runs: not `import type` / `export type … from`, not `import()`. */
    const valueImportsOf = (source: string) =>
        importsOf(
            source
                .replace(/^\s*(?:import|export)\s+type\s+(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s*['"][^'"]+['"]/gm, '')
                .replace(/\bimport\(\s*['"][^'"]+['"]\s*\)/g, '')
        );

    const resolveRelative = (from: string, specifier: string): string | undefined => {
        const base = resolve(dirname(from), specifier);
        return [base, ...SOURCE_EXTENSIONS.map((extension) => base + extension)].find((candidate) => {
            try {
                return statSync(candidate).isFile();
            } catch {
                return false;
            }
        });
    };

    const listSources = (directory: string): string[] =>
        readdirSync(directory, { withFileTypes: true }).flatMap((dirent) => {
            const path = join(directory, dirent.name);
            if (dirent.isDirectory()) return listSources(path);
            return /\.tsx?$/.test(dirent.name) && !/\.test\.tsx?$/.test(dirent.name) ? [path] : [];
        });

    /** Every source file reachable from `entries` through relative imports, with the packages each one imports. */
    const reachable = (entries: string[]) => {
        const seen = new Map<string, string[]>();
        const queue = [...entries];
        while (queue.length > 0) {
            const file = queue.pop() as string;
            if (seen.has(file)) continue;
            const source = readFileSync(file, 'utf8');
            seen.set(file, importsOf(source));
            for (const specifier of valueImportsOf(source).filter((s) => s.startsWith('.'))) {
                const target = resolveRelative(file, specifier);
                if (target) queue.push(target);
            }
        }
        return seen;
    };

    const isSubpathFile = (file: string) => file.startsWith(`${graphqlDirectory}${sep}`) || file === graphqlPlugin;
    const isolatedEntries = listSources(srcRoot).filter((file) => !isSubpathFile(file));

    it('finds the entries to check', () => {
        expect(isolatedEntries).toContain(join(srcRoot, 'index.ts'));
        expect(isolatedEntries.length).toBeGreaterThan(20);
    });

    it('treats the graphql plugin as part of the subpath', () => {
        expect(listSources(srcRoot)).toContain(graphqlPlugin);
        expect(isolatedEntries).not.toContain(graphqlPlugin);
        expect(reachable([join(graphqlDirectory, 'index.ts')]).has(graphqlPlugin)).toBe(true);
    });

    it('detects a graphql import when walking the subpath entry', () => {
        const offenders = [...reachable([join(graphqlDirectory, 'index.ts')])].filter(([, specifiers]) =>
            specifiers.some((specifier) => GRAPHQL_PACKAGE.test(specifier))
        );

        expect(offenders.length).toBeGreaterThan(0);
    });

    it('loads no graphql package from any source outside the ./graphql subpath', () => {
        const offenders = [...reachable(isolatedEntries)]
            .filter(([, specifiers]) => specifiers.some((specifier) => GRAPHQL_PACKAGE.test(specifier)))
            .map(([file]) => file.slice(srcRoot.length + 1));

        expect(offenders).toEqual([]);
    });

    it('reaches no file of src/graphql/ or the graphql plugin from those sources', () => {
        const reached = [...reachable(isolatedEntries).keys()];

        expect(reached.filter(isSubpathFile).map((file) => file.slice(srcRoot.length + 1))).toEqual([]);
    });
});
