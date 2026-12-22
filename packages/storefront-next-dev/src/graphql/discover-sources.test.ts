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
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverSources, isInlineCandidate, isInside, isOperationDocument } from './discover-sources';

vi.mock('node:fs', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs')>();
    return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});

let root: string;

function put(path: string, text = 'query X { a }') {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'discover-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('discoverSources', () => {
    it('updates only dirty files and matches a full scan after adds, edits and deletes', () => {
        const index = { dirty: new Set<string>() };
        const options = { sourceDirectory: 'src', graphqlModule: '@/gql' };
        const scan = () => discoverSources(root, { ...options, index });
        put('src/a.graphql', 'one');
        put('src/b.gql', 'two');
        const original = scan();
        put('src/a.graphql', 'changed');
        put('src/c.ts', "import { gql } from '@/gql'; const op = gql('query C { c }');");
        index.dirty.add(join(root, 'src/a.graphql'));
        index.dirty.add(join(root, 'src/c.ts'));
        const next = scan();
        expect(next).toHaveLength(3);
        expect(next[1]).toBe(original[1]);
        expect(next).toEqual(discoverSources(root, options));
        rmSync(join(root, 'src/a.graphql'));
        put('src/c.ts', 'export {}');
        index.dirty.add(join(root, 'src/a.graphql'));
        index.dirty.add(join(root, 'src/c.ts'));
        expect(scan()).toEqual([original[1]]);
    });

    it('drops a queued operation when its parent directory becomes a file', () => {
        const index = { dirty: new Set<string>() };
        const options = { sourceDirectory: 'src' };
        const scan = () => discoverSources(root, { ...options, index });
        put('src/routes/page.gql');
        put('src/keep.gql', 'original');
        expect(scan()).toHaveLength(2);

        rmSync(join(root, 'src/routes'), { recursive: true });
        put('src/routes', 'now a file');
        index.dirty.add(join(root, 'src/routes/page.gql'));
        expect(scan()).toEqual(discoverSources(root, options));
        expect(index.dirty.size).toBe(0);

        put('src/keep.gql', 'edited');
        index.dirty.add(join(root, 'src/keep.gql'));
        expect(scan()).toEqual([{ file: 'src/keep.gql', text: 'edited' }]);
    });

    it('evicts a cached operation when lstat throws ENOTDIR', () => {
        const index = { dirty: new Set<string>() };
        const scan = () => discoverSources(root, { sourceDirectory: 'src', index });
        put('src/routes/page.gql');
        expect(scan()).toHaveLength(1);

        // Some platforms report a missing entry instead when a parent becomes a file.
        index.dirty.add(join(root, 'src/routes/page.gql'));
        vi.mocked(lstatSync).mockImplementationOnce(() => {
            throw Object.assign(new Error('Not a directory'), { code: 'ENOTDIR' });
        });
        expect(scan()).toEqual([]);
        expect(index.dirty.size).toBe(0);
    });

    it('propagates invalid path errors and retains pending changes for retry', () => {
        const index = { dirty: new Set<string>() };
        const scan = () => discoverSources(root, { sourceDirectory: 'src', index });
        scan();

        // A null byte makes lstat fail consistently across platforms.
        const invalid = join(root, 'src/bad\0.gql');
        index.dirty.add(invalid);
        expect(scan).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }));
        expect(index.dirty.has(invalid)).toBe(true);
    });

    it('ignores dirty TypeScript paths before accessing the filesystem in document-only mode', () => {
        const index = { dirty: new Set<string>() };
        const scan = () => discoverSources(root, { sourceDirectory: 'src', index });
        put('src/routes/page.ts', "import { gql } from '@/gql'; gql('query Page { page }');");
        put('src/keep.gql', 'original');
        expect(scan()).toEqual([{ file: 'src/keep.gql', text: 'original' }]);

        // A queued event can outlive its parent directory. Statting the old path may throw ENOTDIR.
        rmSync(join(root, 'src/routes'), { recursive: true });
        put('src/routes', 'now a file');
        put('src/keep.gql', 'edited');
        index.dirty.add(join(root, 'src/routes/page.ts'));
        index.dirty.add(join(root, 'src/keep.gql'));
        expect(scan()).toEqual([{ file: 'src/keep.gql', text: 'edited' }]);
    });

    it('reads .graphql and .gql files sorted by project-relative POSIX path', () => {
        put('src/b/two.gql', 'two');
        put('src/a/one.graphql', 'one');
        put('src/a/ignored.ts', 'ignored');
        expect(discoverSources(root, { sourceDirectory: 'src' })).toEqual([
            { file: 'src/a/one.graphql', text: 'one' },
            { file: 'src/b/two.gql', text: 'two' },
        ]);
    });

    it('skips node_modules, excluded files and excluded directories', () => {
        put('src/node_modules/pkg/x.graphql');
        put('src/schema.graphql');
        put('src/generated/y.graphql');
        put('src/keep.graphql', 'keep');
        const sources = discoverSources(root, {
            sourceDirectory: 'src',
            excluded: [join(root, 'src/schema.graphql'), join(root, 'src/generated')],
        });
        expect(sources.map((source) => source.file)).toEqual(['src/keep.graphql']);
    });

    it('returns no sources for a missing directory and ignores directories named like documents', () => {
        expect(discoverSources(root, { sourceDirectory: 'missing' })).toEqual([]);
        mkdirSync(join(root, 'src/folder.graphql'), { recursive: true });
        expect(discoverSources(root, { sourceDirectory: 'src' })).toEqual([]);
    });
});

describe('discoverSources with an unreadable source directory', () => {
    it('rethrows errors other than a missing directory', () => {
        put('src', 'not a directory');
        expect(() => discoverSources(root, { sourceDirectory: 'src' })).toThrow(/ENOTDIR/);
    });
});

describe('discoverSources with inline operations', () => {
    const MODULE = '@/graphql/gql';
    const options = { sourceDirectory: 'src', graphqlModule: MODULE };
    const page = (...queries: string[]) =>
        `import { gql } from '${MODULE}';\n${queries.map((q, i) => `export const q${i} = gql('${q}');`).join('\n')}\n`;

    it('adds inline calls with file and line next to .graphql files, sorted by file', () => {
        put('src/b/page.tsx', page('query B { b }', 'query C { c }'));
        put('src/a/ops.graphql', 'query A { a }');
        put('src/z.gql', 'query Z { z }');
        expect(discoverSources(root, options)).toEqual([
            { file: 'src/a/ops.graphql', text: 'query A { a }' },
            { file: 'src/b/page.tsx', text: 'query B { b }', line: 2, inline: true, module: MODULE },
            { file: 'src/b/page.tsx', text: 'query C { c }', line: 3, inline: true, module: MODULE },
            { file: 'src/z.gql', text: 'query Z { z }' },
        ]);
    });

    it('does not look at TypeScript files without graphqlModule', () => {
        put('src/page.ts', page('query B { b }'));
        put('src/broken.ts', 'const = ;');
        expect(discoverSources(root, { sourceDirectory: 'src' })).toEqual([]);
    });

    it('skips unrelated TypeScript files without parsing them', () => {
        put('src/broken.ts', 'const = ;');
        put('src/other.ts', "import { gql } from 'other'; gql('query X { x }');");
        expect(discoverSources(root, options)).toEqual([]);
    });

    it('skips node_modules, declaration files, excluded paths and non-TypeScript files', () => {
        put('src/node_modules/pkg/page.ts', page('query N { n }'));
        put('src/types.d.ts', page('query D { d }'));
        put('src/generated/page.ts', page('query G { g }'));
        put('src/page.js', page('query J { j }'));
        put('src/keep.ts', page('query K { k }'));
        const index = { dirty: new Set<string>() };
        const scan = () => discoverSources(root, { ...options, excluded: [join(root, 'src/generated')], index });
        expect(scan().map((source) => source.text)).toEqual(['query K { k }']);

        for (const file of ['types.d.ts', 'page.js', 'node_modules/pkg/page.ts', 'generated/page.ts', 'keep.ts']) {
            index.dirty.add(join(root, 'src', file));
        }
        put('src/keep.ts', page('query Edited { k }'));
        expect(scan().map((source) => source.text)).toEqual(['query Edited { k }']);
    });

    it('matches a ./ project-relative module against relative imports', () => {
        put('src/routes/page.ts', "import { gql } from '../gql';\nexport const q = gql('query R { r }');\n");
        expect(discoverSources(root, { sourceDirectory: 'src', graphqlModule: './src/gql' })).toEqual([
            { file: 'src/routes/page.ts', text: 'query R { r }', line: 2, inline: true, module: './src/gql' },
        ]);
    });

    it('reports the line the literal starts on when the call opens on an earlier line', () => {
        put('src/page.ts', `import { gql } from '${MODULE}';\nexport const q = gql(\n    \`query A {\n  a }\`\n);\n`);
        expect(discoverSources(root, options)).toEqual([
            { file: 'src/page.ts', text: 'query A {\n  a }', line: 3, inline: true, module: MODULE },
        ]);
    });

    it('tags each call with the module it was imported from, in source order, when several modules are given', () => {
        put(
            'src/page.ts',
            `import { gql } from '${MODULE}';\nimport { gql as other } from '@/other/gql';\n` +
                "export const a = other('query Second { b }');\nexport const b = gql('query First { a }');\n" +
                "export const c = other('query Third { c }');\n"
        );
        const sources = discoverSources(root, { sourceDirectory: 'src', graphqlModule: [MODULE, '@/other/gql'] });
        expect(sources.map(({ text, module }) => [text, module])).toEqual([
            ['query Second { b }', '@/other/gql'],
            ['query First { a }', MODULE],
            ['query Third { c }', '@/other/gql'],
        ]);
    });

    it('reports a call once when several given modules match its import', () => {
        put('src/routes/page.ts', "import { gql } from '../gql';\nexport const q = gql('query R { r }');\n");
        const sources = discoverSources(root, {
            sourceDirectory: 'src',
            graphqlModule: ['./src/gql', './src/gql.ts'],
        });
        expect(sources.map(({ text, module }) => [text, module])).toEqual([['query R { r }', './src/gql']]);
    });

    it('fails with file:line:col for an invalid placeholder call', () => {
        put('src/page.ts', `import { gql } from '${MODULE}';\nexport const q = gql(source);\n`);
        expect(() => discoverSources(root, options)).toThrow(/^src\/page\.ts:2:\d+: gql\(\) needs exactly one string/);
    });
});

describe('isInlineCandidate', () => {
    it('matches .ts and .tsx but not declaration files', () => {
        expect(isInlineCandidate('a.ts')).toBe(true);
        expect(isInlineCandidate('a.tsx')).toBe(true);
        expect(isInlineCandidate('a.d.ts')).toBe(false);
        expect(isInlineCandidate('a.js')).toBe(false);
    });
});

describe('isOperationDocument', () => {
    it('matches the document extensions only', () => {
        expect(isOperationDocument('a.graphql')).toBe(true);
        expect(isOperationDocument('a.gql')).toBe(true);
        expect(isOperationDocument('a.ts')).toBe(false);
    });
});

describe('isInside', () => {
    it('accepts the directory itself and descendants only', () => {
        expect(isInside('/a/b', '/a/b')).toBe(true);
        expect(isInside('/a/b', '/a/b/c/d')).toBe(true);
        expect(isInside('/a/b', '/a/bc')).toBe(false);
        expect(isInside('/a/b', '/a')).toBe(false);
        expect(isInside('/a/b', '/x')).toBe(false);
    });
});
