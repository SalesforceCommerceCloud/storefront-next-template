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
/**
 * Contract of the `./graphql` subpath entry. `graphql` and `@graphql-tools/*` are optional peers, so the entry exposes
 * a fixed runtime surface and its sources are the only ones that may import them: every other entry loads without them
 * installed, and the kernel itself stays free of the template, the router and HTTP frameworks.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { createEngine } from './engine';
import { createInProcessExecutor } from './in-process';
import { createRemoteEngine, RemoteExecutorError } from './remote-engine';
import { createRemoteHandler, REMOTE_CONTENT_TYPE } from './remote-handler';
import { composeSchema } from './schema';

describe('public surface', () => {
    test('exports exactly the engine, the in-process executor, the remote engine and handler and the schema composer at runtime', async () => {
        const entry = await import('./index');

        expect(Object.keys(entry).sort()).toEqual([
            'REMOTE_CONTENT_TYPE',
            'RemoteExecutorError',
            'composeSchema',
            'createEngine',
            'createInProcessExecutor',
            'createRemoteEngine',
            'createRemoteHandler',
        ]);
    });

    test('re-exports the implementations of the kernel modules', async () => {
        const entry = await import('./index');

        expect(entry.createEngine).toBe(createEngine);
        expect(entry.createInProcessExecutor).toBe(createInProcessExecutor);
        expect(entry.createRemoteEngine).toBe(createRemoteEngine);
        expect(entry.createRemoteHandler).toBe(createRemoteHandler);
        expect(entry.RemoteExecutorError).toBe(RemoteExecutorError);
        expect(entry.REMOTE_CONTENT_TYPE).toBe(REMOTE_CONTENT_TYPE);
        expect(entry.composeSchema).toBe(composeSchema);
    });
});

describe('entry boundary', () => {
    const graphqlDir = dirname(fileURLToPath(import.meta.url));
    const srcRoot = join(graphqlDir, '..');
    const GRAPHQL_PACKAGE = /(?:from|import\()\s*['"](?:graphql|@graphql-tools\/[^'"]+|graphql\/[^'"]+)['"]/;

    const listSources = (directory: string): string[] =>
        readdirSync(directory, { withFileTypes: true }).flatMap((dirent) => {
            const path = join(directory, dirent.name);
            if (dirent.isDirectory()) return dirent.name === 'graphql' ? [] : listSources(path);
            return /\.tsx?$/.test(dirent.name) && !/\.test\.tsx?$/.test(dirent.name) ? [path] : [];
        });

    describe('optional graphql peers', () => {
        const sources = listSources(srcRoot);

        test('finds the sources outside src/graphql', () => {
            expect(sources.length).toBeGreaterThan(20);
        });

        test('imports no graphql package outside src/graphql', () => {
            const offenders = sources
                .filter((file) => GRAPHQL_PACKAGE.test(readFileSync(file, 'utf8')))
                .map((file) => relative(srcRoot, file));

            expect(offenders).toEqual([]);
        });
    });

    describe('kernel module graph', () => {
        const kernel = readdirSync(graphqlDir).filter((file) => /\.ts$/.test(file) && !file.includes('.test.'));

        const specifiers = (file: string) =>
            [...readFileSync(join(graphqlDir, file), 'utf8').matchAll(/(?:from|import\()\s*'([^']+)'/g)].map(
                (match) => match[1] as string
            );

        test('finds the kernel sources', () => {
            expect(kernel).toEqual(
                expect.arrayContaining([
                    'engine.ts',
                    'index.ts',
                    'instrument.ts',
                    'in-process.ts',
                    'schema.ts',
                    'types.ts',
                ])
            );
        });

        test.each(kernel)('%s imports only graphql packages and siblings', (file) => {
            for (const specifier of specifiers(file)) {
                expect(specifier).toMatch(
                    /^(\.\/|graphql$|graphql\/validation\/validate$|@graphql-tools\/(schema|utils)$)/
                );
            }
        });
    });
});
