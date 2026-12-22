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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kind } from 'graphql';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import loadInlineOperationsDefault, { inlineOperations, loadInlineOperations } from './codegen-loader';

const MODULE = '@/graphql/generated/in-process/gql';

let root: string;

function put(path: string, text: string) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'codegen-loader-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('loadInlineOperations', () => {
    it('returns one source per inline call, located by absolute path and the line the literal opens on', () => {
        put('src/a.ts', `import { gql } from '${MODULE}';\n\nexport const A = gql('query A { a }');\n`);
        put('src/b.tsx', `import { graphql } from '${MODULE}';\nexport const B = graphql(\`query B { b }\`);\n`);
        const sources = loadInlineOperations('src', { graphqlModule: MODULE, cwd: root });
        expect(sources.map(({ location, rawSDL }) => ({ location, rawSDL }))).toEqual([
            { location: `${join(root, 'src/a.ts')}:3`, rawSDL: 'query A { a }' },
            { location: `${join(root, 'src/b.tsx')}:2`, rawSDL: 'query B { b }' },
        ]);
        expect(sources.map((source) => source.document.kind)).toEqual([Kind.DOCUMENT, Kind.DOCUMENT]);
        expect(sources[0]?.document.loc).toBeUndefined();
    });

    it('is also the default export, which is how Codegen picks a loader out of a module', () => {
        expect(loadInlineOperationsDefault).toBe(loadInlineOperations);
    });

    it('accepts an absolute pointer and defaults to the process working directory', () => {
        put('src/a.ts', `import { gql } from '${MODULE}';\nexport const A = gql('query A { a }');\n`);
        const sources = loadInlineOperations(join(root, 'src'), { graphqlModule: MODULE, cwd: root });
        expect(sources.map((source) => source.location)).toEqual([`${join(root, 'src/a.ts')}:2`]);
        const previous = process.cwd();
        process.chdir(root);
        try {
            expect(loadInlineOperations('src', { graphqlModule: MODULE }).map((source) => source.location)).toEqual([
                `${join(process.cwd(), 'src/a.ts')}:2`,
            ]);
        } finally {
            process.chdir(previous);
        }
    });

    it('ignores operation documents, files that do not import the module, declaration files and node_modules', () => {
        put('src/a.graphql', 'query A { a }');
        put('src/plain.ts', `export const x = gql('query X { x }');\n`);
        put('src/types.d.ts', `import { gql } from '${MODULE}';\nexport const y = gql('query Y { y }');\n`);
        put(
            'src/node_modules/pkg/index.ts',
            `import { gql } from '${MODULE}';\nexport const z = gql('query Z { z }');\n`
        );
        expect(loadInlineOperations('src', { graphqlModule: MODULE, cwd: root })).toEqual([]);
    });

    it('skips excluded paths', () => {
        put('src/a.ts', `import { gql } from '${MODULE}';\nexport const A = gql('query A { a }');\n`);
        put('src/fixtures/b.ts', `import { gql } from '${MODULE}';\nexport const B = gql('query B { b }');\n`);
        const sources = loadInlineOperations('src', { graphqlModule: MODULE, exclude: ['src/fixtures'], cwd: root });
        expect(sources.map((source) => source.location)).toEqual([`${join(root, 'src/a.ts')}:2`]);
    });

    it('scans the directory in front of the first glob character when the pointer is a glob', () => {
        put('src/a.ts', `import { gql } from '${MODULE}';\nexport const A = gql('query A { a }');\n`);
        put('other/b.ts', `import { gql } from '${MODULE}';\nexport const B = gql('query B { b }');\n`);
        for (const pointer of ['src/**/*.{ts,tsx}', 'src/*.ts', 'src/f?o/x.ts', 'src/[a]/x.ts']) {
            const sources = loadInlineOperations(pointer, { graphqlModule: MODULE, cwd: root });
            expect(sources.map((source) => source.location)).toEqual([`${join(root, 'src/a.ts')}:2`]);
        }
    });

    it('scans the project root for a pointer that starts with a glob', () => {
        put('a.ts', `import { gql } from '${MODULE}';\nexport const A = gql('query A { a }');\n`);
        const sources = loadInlineOperations('**/*.ts', { graphqlModule: MODULE, cwd: root });
        expect(sources.map((source) => source.location)).toEqual([`${join(root, 'a.ts')}:2`]);
    });

    it('returns nothing for a directory that does not exist', () => {
        expect(loadInlineOperations('missing', { graphqlModule: MODULE, cwd: root })).toEqual([]);
    });

    it('rejects a missing graphqlModule, which is what identifies the placeholder calls', () => {
        expect(() => loadInlineOperations('src', { cwd: root })).toThrow(/graphqlModule/);
        expect(() => loadInlineOperations('src', { graphqlModule: [], cwd: root })).toThrow(/graphqlModule/);
    });

    it('reads the calls of every listed module', () => {
        put('src/a.ts', `import { gql } from '${MODULE}';\nexport const A = gql('query A { a }');\n`);
        put('src/b.ts', "import { gql } from './a-gql';\nexport const B = gql('query B { b }');\n");
        const sources = loadInlineOperations('src', { graphqlModule: [MODULE, './src/a-gql'], cwd: root });
        expect(sources.map((source) => source.rawSDL)).toEqual(['query A { a }', 'query B { b }']);
    });

    it('rejects a call that is not one static string, naming file, line and column', () => {
        put('src/a.ts', `import { gql } from '${MODULE}';\nexport const A = gql(\`query A { \${field} }\`);\n`);
        expect(() => loadInlineOperations('src', { graphqlModule: MODULE, cwd: root })).toThrow(/^src\/a\.ts:2:/);
    });
});

describe('inlineOperations', () => {
    it('builds the documents entry for the loader, scanning src by default; the glob key is what Codegen watches', () => {
        expect(inlineOperations({ graphqlModule: MODULE })).toEqual({
            'src/**/*.{ts,tsx}': { loader: loadInlineOperations, graphqlModule: MODULE },
        });
    });

    it('takes the directory and the exclude globs', () => {
        expect(inlineOperations({ graphqlModule: MODULE, directory: 'app', exclude: ['app/fixtures'] })).toEqual({
            'app/**/*.{ts,tsx}': { loader: loadInlineOperations, graphqlModule: MODULE, exclude: ['app/fixtures'] },
        });
    });
});
