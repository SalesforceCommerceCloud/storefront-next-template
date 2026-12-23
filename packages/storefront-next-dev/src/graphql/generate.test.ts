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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderResolverTypes } from './generate-resolver-types';
import { generateGraphqlOperations, resolveOperationPaths, type GraphqlOperationsOptions } from './generate';

vi.mock('./generate-resolver-types', { spy: true });

const SDL = 'type Product { id: ID! name: String } type Query { products(ids: [String!]!): [Product!]! }';
const IN_PROCESS = 'src/generated/in-process';
const HTTP = 'src/generated/http';
const MANIFEST = 'src/generated/persisted-operations.json';
const options: GraphqlOperationsOptions = {
    schema: 'src/schema.graphql',
    inProcess: { outputDirectory: IN_PROCESS },
    http: { outputDirectory: HTTP, manifest: MANIFEST },
    copyrightYear: 2026,
};

let root: string;

function put(path: string, text: string) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
}
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const query = (name: string) => `query ${name}($ids: [String!]!) { products(ids: $ids) { id } }`;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'generate-'));
    put('src/schema.graphql', SDL);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('generateGraphqlOperations', () => {
    it('keeps both trees and the manifest in sync when indexed operations change or disappear', async () => {
        const index = { dirty: new Set<string>() };
        put('src/a.graphql', query('First'));
        put('src/b.graphql', query('Second'));
        await generateGraphqlOperations(root, options, index);

        put('src/a.graphql', query('Renamed'));
        rmSync(join(root, 'src/b.graphql'));
        index.dirty.add(join(root, 'src/a.graphql'));
        index.dirty.add(join(root, 'src/b.graphql'));
        const result = await generateGraphqlOperations(root, options, index);
        expect(result.operations).toEqual(['Renamed']);
        for (const tree of [HTTP, IN_PROCESS]) {
            expect(result.removed).toContain(`${tree}/First.ts`);
            expect(result.removed).toContain(`${tree}/Second.ts`);
        }
        expect(result.written).toContain(MANIFEST);
        expect(await generateGraphqlOperations(root, { ...options, check: true })).toMatchObject({
            written: [],
            removed: [],
        });
    });

    it('recovers after an invalid edit without losing other indexed operations', async () => {
        const index = { dirty: new Set<string>() };
        put('src/a.graphql', query('First'));
        await generateGraphqlOperations(root, options, index);
        const manifest = read(MANIFEST);

        put('src/b.graphql', 'query Broken { missingField }');
        index.dirty.add(join(root, 'src/b.graphql'));
        await expect(generateGraphqlOperations(root, options, index)).rejects.toThrow(/missingField/);
        expect(read(MANIFEST)).toBe(manifest);

        put('src/b.graphql', query('Second'));
        index.dirty.add(join(root, 'src/b.graphql'));
        const result = await generateGraphqlOperations(root, options, index);
        expect(result.operations).toEqual(['First', 'Second']);
        expect(await generateGraphqlOperations(root, { ...options, check: true })).toMatchObject({
            written: [],
            removed: [],
        });
    });

    it('writes both trees and the manifest from the schema and operation documents', async () => {
        put('src/queries/products.graphql', 'query Products($ids: [String!]!) { products(ids: $ids) { id name } }');
        const result = await generateGraphqlOperations(root, options);
        expect(result.operations).toEqual(['Products']);
        expect(result.skipped).toEqual([]);
        expect(result.removed).toEqual([]);
        expect(result.written.sort()).toEqual([
            `${HTTP}/Products.ts`,
            `${HTTP}/gql.ts`,
            `${HTTP}/index.ts`,
            `${IN_PROCESS}/Products.ts`,
            `${IN_PROCESS}/gql.ts`,
            `${IN_PROCESS}/index.ts`,
            MANIFEST,
        ]);
        expect(read(`${IN_PROCESS}/Products.ts`)).toContain('export type ProductsQueryVariables');
        expect(read(`${IN_PROCESS}/Products.ts`)).toContain('InProcessDocument');
        expect(read(`${HTTP}/Products.ts`)).toContain('export const ProductsFetch');
        const manifest = JSON.parse(read(MANIFEST)) as Array<{ name: string }>;
        expect(manifest.map((entry) => entry.name)).toEqual(['Products']);
    });

    it('writes only the configured tree', async () => {
        put('src/a.graphql', query('A'));
        const { schema, copyrightYear } = options;
        await generateGraphqlOperations(root, { schema, copyrightYear, inProcess: { outputDirectory: IN_PROCESS } });
        expect(existsSync(join(root, IN_PROCESS, 'A.ts'))).toBe(true);
        expect(existsSync(join(root, HTTP))).toBe(false);
        expect(existsSync(join(root, MANIFEST))).toBe(false);
        rmSync(join(root, IN_PROCESS), { recursive: true });
        await generateGraphqlOperations(root, { schema, copyrightYear, http: { outputDirectory: HTTP } });
        expect(existsSync(join(root, HTTP, 'A.ts'))).toBe(true);
        expect(existsSync(join(root, IN_PROCESS))).toBe(false);
        expect(existsSync(join(root, MANIFEST))).toBe(false);
    });

    it('reports the operations the in-process tree skips and still generates them for HTTP', async () => {
        put('src/schema.graphql', 'union U = A | B type A { a: Int } type B { b: Int } type Query { u: U }');
        put('src/u.graphql', 'query U { u { ... on A { a } } }');
        const result = await generateGraphqlOperations(root, options);
        expect(result.operations).toEqual(['U']);
        expect(result.skipped).toEqual([
            {
                name: 'U',
                file: 'src/u.graphql',
                reason: expect.stringMatching(/abstract type: selections on interfaces and unions are not supported/),
            },
        ]);
        expect(existsSync(join(root, IN_PROCESS, 'U.ts'))).toBe(false);
        expect(existsSync(join(root, HTTP, 'U.ts'))).toBe(true);
        expect((JSON.parse(read(MANIFEST)) as Array<{ name: string }>).map((entry) => entry.name)).toEqual(['U']);
    });

    it('reports every skipped operation, in the order of its file', async () => {
        put('src/schema.graphql', 'union U = A | B type A { a: Int } type B { b: Int } type Query { u: U }');
        put('src/b.graphql', 'query SecondU { u { ... on A { a } } }');
        put('src/a.graphql', 'query FirstU { u { ... on B { b } } }');
        const result = await generateGraphqlOperations(root, options);
        expect(result.skipped.map(({ name, file }) => [name, file])).toEqual([
            ['FirstU', 'src/a.graphql'],
            ['SecondU', 'src/b.graphql'],
        ]);
    });

    it('does not rewrite unchanged output and does not treat the schema or outputs as operation sources', async () => {
        put('src/queries/products.graphql', query('Products'));
        await generateGraphqlOperations(root, options);
        expect(await generateGraphqlOperations(root, options)).toEqual({
            operations: ['Products'],
            skipped: [],
            inlineFiles: [],
            effectSources: [],
            written: [],
            removed: [],
        });
    });

    it('does not treat the draft schema beside the schema as an operation source', async () => {
        put('src/queries/products.graphql', query('Products'));
        put('src/schema.draft.graphql', 'type Query { other: Int }');
        expect((await generateGraphqlOperations(root, options)).operations).toEqual(['Products']);
    });

    it('produces identical output for a document with CRLF line endings', async () => {
        const document = 'query A($ids: [String!]!) {\n  products(ids: $ids) {\n    id\n  }\n}\n';
        put('src/a.graphql', document);
        await generateGraphqlOperations(root, options);
        const files = [`${IN_PROCESS}/A.ts`, `${HTTP}/A.ts`, MANIFEST];
        const lf = files.map(read);
        put('src/a.graphql', document.replace(/\n/g, '\r\n'));
        expect((await generateGraphqlOperations(root, options)).written).toEqual([]);
        expect(files.map(read)).toEqual(lf);
    });

    it('does not rewrite a file whose only difference is the header year', async () => {
        put('src/a.graphql', query('A'));
        await generateGraphqlOperations(root, options);
        const next = await generateGraphqlOperations(root, { ...options, copyrightYear: 2040 });
        expect(next.written).toEqual([]);
        expect(read(`${IN_PROCESS}/A.ts`)).toContain('Copyright 2026 Salesforce');
    });

    it('rewrites only what changed and prunes generated modules of removed operations in both trees', async () => {
        put('src/a.graphql', query('A'));
        put('src/b.graphql', query('B'));
        await generateGraphqlOperations(root, options);
        rmSync(join(root, 'src/b.graphql'));
        const result = await generateGraphqlOperations(root, options);
        expect(result.removed.sort()).toEqual([`${HTTP}/B.ts`, `${IN_PROCESS}/B.ts`]);
        expect(result.written.sort()).toEqual([`${HTTP}/index.ts`, `${IN_PROCESS}/index.ts`, MANIFEST]);
        expect(existsSync(join(root, IN_PROCESS, 'B.ts'))).toBe(false);
    });

    it('keeps the module of an operation whose name changes only in case', async () => {
        put('src/a.graphql', query('getCart'));
        await generateGraphqlOperations(root, options);
        put('src/a.graphql', query('GetCart'));
        await generateGraphqlOperations(root, options);
        for (const directory of [IN_PROCESS, HTTP])
            expect(readdirSync(join(root, directory)).sort()).toEqual(['GetCart.ts', 'gql.ts', 'index.ts']);
        expect(read(`${IN_PROCESS}/index.ts`)).toContain('"./GetCart"');
    });

    it('generates the gql modules even without operations', async () => {
        await generateGraphqlOperations(root, options);
        for (const directory of [IN_PROCESS, HTTP])
            expect(read(`${directory}/gql.ts`)).toContain('export function gql(source: string): unknown');
        expect(read(MANIFEST)).toBe('[]\n');
        expect(read(`${IN_PROCESS}/index.ts`)).toContain('export {};');
    });

    describe('inline operations', () => {
        const withModules = {
            ...options,
            inProcess: { outputDirectory: IN_PROCESS, graphqlModule: '@/generated/in-process/gql' },
            http: { outputDirectory: HTTP, graphqlModule: '@/generated/http/gql', manifest: MANIFEST },
        };
        const page = (module: string, name: string) =>
            `import { gql } from '${module}';\nexport const q = gql('query ${name} { products(ids: []) { id name } }');\n`;

        it('lists a file with several inline calls once', async () => {
            put(
                'src/two.ts',
                `import { gql } from '@/generated/in-process/gql';\nexport const a = gql('query One { products(ids: []) { id } }');\nexport const b = gql('query Two { products(ids: []) { id } }');\n`
            );
            const result = await generateGraphqlOperations(root, withModules);
            expect(result.operations).toEqual(['One', 'Two']);
            expect(result.inlineFiles).toEqual([join(root, 'src/two.ts')]);
        });

        it('assigns each call to the gql module of the tree its import names', async () => {
            put('src/a.graphql', query('A'));
            put('src/loader.ts', page('@/generated/in-process/gql', 'Loader'));
            put('src/client.ts', page('@/generated/http/gql', 'Client'));
            const result = await generateGraphqlOperations(root, withModules);
            expect(result.operations).toEqual(['A', 'Client', 'Loader']);
            expect(result.inlineFiles.sort()).toEqual([join(root, 'src/client.ts'), join(root, 'src/loader.ts')]);
            expect(read(`${IN_PROCESS}/gql.ts`)).toContain(
                'export function gql(source: "query Loader { products(ids: []) { id name } }"): typeof LoaderDocument;'
            );
            expect(read(`${IN_PROCESS}/gql.ts`)).not.toContain('ClientDocument');
            expect(read(`${HTTP}/gql.ts`)).toContain('typeof ClientDocument');
            expect(read(`${HTTP}/gql.ts`)).not.toContain('LoaderDocument');
            expect(read(`${IN_PROCESS}/Client.ts`)).toContain('export type ClientQuery');
            expect(await generateGraphqlOperations(root, withModules)).toMatchObject({ written: [], removed: [] });
        });

        it('prunes the module of an inline operation whose call was removed and rewrites the overloads', async () => {
            put('src/page.ts', page('@/generated/in-process/gql', 'Inline'));
            await generateGraphqlOperations(root, withModules);
            put('src/page.ts', 'export {};\n');
            const result = await generateGraphqlOperations(root, withModules);
            expect(result.removed.sort()).toEqual([`${HTTP}/Inline.ts`, `${IN_PROCESS}/Inline.ts`]);
            expect(result.written).toContain(`${IN_PROCESS}/gql.ts`);
            expect(read(`${IN_PROCESS}/gql.ts`)).not.toContain('Inline');
        });

        it('accepts several spellings of one gql module and keeps the calls in that tree', async () => {
            put('src/routes/loader.ts', page('../generated/in-process/gql', 'Relative'));
            put('src/loader.ts', page('@/generated/in-process/gql', 'Alias'));
            put('src/client.ts', page('@/generated/http/gql', 'Client'));
            const result = await generateGraphqlOperations(root, {
                ...withModules,
                inProcess: {
                    outputDirectory: IN_PROCESS,
                    graphqlModule: ['@/generated/in-process/gql', './src/generated/in-process/gql'],
                },
            });
            expect(result.operations).toEqual(['Alias', 'Client', 'Relative']);
            expect(read(`${IN_PROCESS}/gql.ts`)).toContain('typeof AliasDocument');
            expect(read(`${IN_PROCESS}/gql.ts`)).toContain('typeof RelativeDocument');
            expect(read(`${IN_PROCESS}/gql.ts`)).not.toContain('ClientDocument');
            expect(read(`${HTTP}/gql.ts`)).toContain('typeof ClientDocument');
            expect(read(`${HTTP}/gql.ts`)).not.toContain('AliasDocument');
        });

        it('ignores inline calls without a graphqlModule', async () => {
            put('src/page.ts', page('@/generated/in-process/gql', 'Inline'));
            expect((await generateGraphqlOperations(root, options)).operations).toEqual([]);
        });

        it('fails for an inline operation of the in-process module that the executor rejects', async () => {
            put('src/schema.graphql', 'union U = A | B type A { a: Int } type B { b: Int } type Query { u: U }');
            put(
                'src/page.ts',
                "import { gql } from '@/generated/in-process/gql';\nexport const q = gql('query U { u { ... on A { a } } }');\n"
            );
            await expect(generateGraphqlOperations(root, withModules)).rejects.toThrow(/^src\/page\.ts:2: U: /);
        });
    });

    it('ignores documents and inline calls under excluded files and directories', async () => {
        put('src/queries/products.graphql', query('Products'));
        put('src/skipped/other.graphql', query('Other'));
        put('src/skipped/page.ts', `import { gql } from '@/gql';\ngql('query Inline { products(ids: []) { id } }');\n`);
        put('src/single.graphql', query('Single'));
        const result = await generateGraphqlOperations(root, {
            ...options,
            inProcess: { outputDirectory: IN_PROCESS, graphqlModule: '@/gql' },
            exclude: ['src/skipped', 'src/single.*'],
        });
        expect(result.operations).toEqual(['Products']);
        expect(result.inlineFiles).toEqual([]);
    });

    it('leaves files in the output directories that were not generated', async () => {
        put(`${IN_PROCESS}/notes.ts`, 'export const notes = 1;');
        put(`${HTTP}/readme.md`, 'text');
        await generateGraphqlOperations(root, options);
        expect(existsSync(join(root, IN_PROCESS, 'notes.ts'))).toBe(true);
        expect(existsSync(join(root, HTTP, 'readme.md'))).toBe(true);
    });

    it('honors sourceDirectory and typesModule', async () => {
        put('src/outside.graphql', 'query Outside { nope }');
        put('docs/ops/a.graphql', query('A'));
        await generateGraphqlOperations(root, {
            ...options,
            sourceDirectory: 'docs',
            inProcess: { outputDirectory: IN_PROCESS, typesModule: '@/runtime' },
        });
        expect(read(`${IN_PROCESS}/A.ts`)).toContain('from "@/runtime";');
    });

    it('throws for an invalid operation and writes nothing', async () => {
        put('src/bad.graphql', 'query Bad { missing }');
        await expect(generateGraphqlOperations(root, options)).rejects.toThrow(/src\/bad.graphql: Bad: /);
        expect(existsSync(join(root, 'src/generated'))).toBe(false);
    });

    it('throws when the schema file is missing', async () => {
        await expect(generateGraphqlOperations(root, { ...options, schema: 'src/none.graphql' })).rejects.toThrow(
            /ENOENT/
        );
    });

    it('throws without any output', async () => {
        await expect(generateGraphqlOperations(root, { schema: options.schema })).rejects.toThrow(
            /at least one output: inProcess, http or both/
        );
    });
});

describe('resolver types', () => {
    const RESOLVER_TYPES = 'src/generated/resolver-types.ts';
    const withResolverTypes = (resolverTypes: GraphqlOperationsOptions['resolverTypes']) => ({
        ...options,
        resolverTypes,
    });

    it('writes Resolvers<Context> for the schema, with the configured context and mappers', async () => {
        const result = await generateGraphqlOperations(
            root,
            withResolverTypes({
                file: RESOLVER_TYPES,
                contextType: '@/context#AppContext',
                mappers: { Product: '@/backend#Item as BackendItem' },
            })
        );
        expect(result.written).toContain(RESOLVER_TYPES);
        const text = read(RESOLVER_TYPES);
        expect(text).toContain('export type Resolvers<ContextType = AppContext> = {');
        expect(text).toContain("import type { AppContext } from '@/context';");
        expect(text).toContain("import type { Item as BackendItem } from '@/backend';");
        expect(text).toContain('export type QueryProductsArgs = {');
    });

    it('types an enum with the configured type of its internal values', async () => {
        put('src/schema.graphql', `enum Tone { WARM COLD } ${SDL} extend type Query { tone: Tone }`);
        await generateGraphqlOperations(
            root,
            withResolverTypes({ file: RESOLVER_TYPES, enumValues: { Tone: '@/backend#ToneValue as BackendTone' } })
        );
        const text = read(RESOLVER_TYPES);
        expect(text).toContain("import type { ToneValue as BackendTone } from '@/backend';");
        expect(text).toContain('import Tone = BackendTone;');
    });

    it('puts the configured year in the header, or the current year without one', async () => {
        await generateGraphqlOperations(root, withResolverTypes({ file: RESOLVER_TYPES }));
        expect(read(RESOLVER_TYPES)).toContain('Copyright 2026');
        await generateGraphqlOperations(root, {
            ...withResolverTypes({ file: RESOLVER_TYPES }),
            copyrightYear: undefined,
        });
        expect(read(RESOLVER_TYPES)).toContain(`Copyright ${new Date().getFullYear()}`);
    });

    it('is generated without operations and does not count as an operation source', async () => {
        const result = await generateGraphqlOperations(root, withResolverTypes({ file: RESOLVER_TYPES }));
        expect(result.operations).toEqual([]);
        expect(read(RESOLVER_TYPES)).toContain('export type Resolvers<ContextType = any>');
    });

    it('restores missing resolver types from the cache after an operation edit without rendering again', async () => {
        const index = { dirty: new Set<string>() };
        const resolverOptions = withResolverTypes({ file: RESOLVER_TYPES });
        vi.mocked(renderResolverTypes).mockClear();
        put('src/a.graphql', query('First'));
        await generateGraphqlOperations(root, resolverOptions, index);
        const original = read(RESOLVER_TYPES);

        put('src/a.graphql', query('Renamed'));
        index.dirty.add(join(root, 'src/a.graphql'));
        rmSync(join(root, RESOLVER_TYPES));
        const result = await generateGraphqlOperations(root, resolverOptions, index);
        expect(result.operations).toEqual(['Renamed']);
        expect(result.written).toContain(RESOLVER_TYPES);
        expect(read(RESOLVER_TYPES)).toBe(original);
        expect(renderResolverTypes).toHaveBeenCalledTimes(1);
    });

    it('replaces cached resolver types when the SDL changes and reuses the new result', async () => {
        const index = { dirty: new Set<string>() };
        const resolverOptions = withResolverTypes({ file: RESOLVER_TYPES });
        vi.mocked(renderResolverTypes).mockClear();
        await generateGraphqlOperations(root, resolverOptions, index);

        put('src/schema.graphql', `${SDL} extend type Query { version: String }`);
        const changed = await generateGraphqlOperations(root, resolverOptions, index);
        expect(changed.written).toEqual([RESOLVER_TYPES]);
        expect(read(RESOLVER_TYPES)).toContain('version?: Resolver<');

        const unchanged = await generateGraphqlOperations(root, resolverOptions, index);
        expect(unchanged.written).toEqual([]);
        expect(renderResolverTypes).toHaveBeenCalledTimes(2);
    });

    it('does not rewrite unchanged output, rewrites it when the schema changes', async () => {
        const resolverOptions = withResolverTypes({ file: RESOLVER_TYPES });
        await generateGraphqlOperations(root, resolverOptions);
        expect((await generateGraphqlOperations(root, resolverOptions)).written).toEqual([]);
        put('src/schema.graphql', `${SDL} extend type Query { version: String }`);
        expect((await generateGraphqlOperations(root, resolverOptions)).written).toEqual([RESOLVER_TYPES]);
        expect(read(RESOLVER_TYPES)).toContain('version?: Resolver<');
    });

    it('does not write the file without the option', async () => {
        await generateGraphqlOperations(root, options);
        expect(existsSync(join(root, RESOLVER_TYPES))).toBe(false);
    });

    it('uses the scalar map of the options', async () => {
        put('src/schema.graphql', `scalar Money ${SDL}`);
        await generateGraphqlOperations(root, {
            ...withResolverTypes({ file: RESOLVER_TYPES }),
            scalars: { Money: 'number' },
        });
        expect(read(RESOLVER_TYPES)).toContain('Money: { input: number; output: number; }');
    });

    it('resolves the file against the project root', () => {
        const paths = resolveOperationPaths(root, withResolverTypes({ file: RESOLVER_TYPES }));
        expect(paths.resolverTypes).toBe(join(root, RESOLVER_TYPES));
        expect(resolveOperationPaths(root, options).resolverTypes).toBeUndefined();
    });

    it('rejects a file outside the project, inside an output directory, or that is the schema, the schema module or the manifest', () => {
        expect(() => resolveOperationPaths(root, withResolverTypes({ file: '../types.ts' }))).toThrow(
            /resolverTypes\.file must be inside the project/
        );
        const message =
            /resolverTypes\.file must not be the schema, the schema module or the manifest, nor inside an output directory/;
        for (const file of [`${IN_PROCESS}/resolvers.ts`, `${HTTP}/x/resolvers.ts`, 'src/schema.graphql', MANIFEST])
            expect(() => resolveOperationPaths(root, withResolverTypes({ file }))).toThrow(message);
        expect(() =>
            resolveOperationPaths(root, {
                ...withResolverTypes({ file: 'src/schema.ts' }),
                schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
            })
        ).toThrow(message);
    });
});

describe('resolveOperationPaths', () => {
    it('resolves paths against the project root with src as the default source directory', () => {
        const paths = resolveOperationPaths(root, options);
        expect(paths.sourceDirectory).toBe(join(root, 'src'));
        expect(paths.schema).toBe(join(root, 'src/schema.graphql'));
        expect(paths.manifest).toBe(join(root, MANIFEST));
        expect(paths.trees).toEqual([
            { kind: 'in-process', directory: join(root, IN_PROCESS), graphqlModules: [] },
            { kind: 'http', directory: join(root, HTTP), graphqlModules: [] },
        ]);
        expect(resolveOperationPaths(root, { ...options, http: { outputDirectory: HTTP } }).manifest).toBeUndefined();
    });

    it.each([
        ['schema', { schema: '../schema.graphql' }],
        ['sourceDirectory', { sourceDirectory: '..' }],
        ['inProcess.outputDirectory', { inProcess: { outputDirectory: '../out' } }],
        ['http.outputDirectory', { http: { outputDirectory: '../out' } }],
        ['manifest', { http: { outputDirectory: HTTP, manifest: '/tmp/manifest.json' } }],
        ['inProcess.outputDirectory', { inProcess: { outputDirectory: '.' } }],
    ])('rejects a %s outside the project', (_label, override) => {
        expect(() => resolveOperationPaths(root, { ...options, ...override })).toThrow(/must be inside the project/);
    });

    it('rejects an effect types tsconfig outside the project', () => {
        const effectTypes = {
            file: 'src/effect-types.ts',
            handlers: { module: 'src/effects.ts', export: 'effectHandlers' },
        };
        expect(() =>
            resolveOperationPaths(root, { ...options, effectTypes: { ...effectTypes, tsconfig: '../tsconfig.json' } })
        ).toThrow(/effectTypes\.tsconfig must be inside the project/);
        expect(() =>
            resolveOperationPaths(root, { ...options, effectTypes: { ...effectTypes, tsconfig: 'tsconfig.json' } })
        ).not.toThrow();
    });

    it('matches exclude globs against the file and its parent directories', () => {
        const { isExcluded } = resolveOperationPaths(root, {
            ...options,
            exclude: ['src/skipped', 'src/**/__fixtures__', './src/*.tmp.graphql', 'src/{a,b}/x.ts'],
        });
        for (const path of [
            'src/skipped/deep/x.ts',
            'src/a/b/__fixtures__/x.graphql',
            'src/one.tmp.graphql',
            'src/b/x.ts',
        ])
            expect(isExcluded(join(root, path))).toBe(true);
        for (const path of ['src/other/x.ts', 'src/sub/one.tmp.graphql', 'src/c/x.ts'])
            expect(isExcluded(join(root, path))).toBe(false);
        expect(resolveOperationPaths(root, options).isExcluded(join(root, 'src/skipped/x.ts'))).toBe(false);
    });

    it('resolves the schema module inside the project and rejects one outside', () => {
        expect(
            resolveOperationPaths(root, { ...options, schema: { module: 'src/schema.ts', file: 'src/schema.graphql' } })
                .schemaModule
        ).toBe(join(root, 'src/schema.ts'));
        expect(resolveOperationPaths(root, options).schemaModule).toBeUndefined();
        expect(() =>
            resolveOperationPaths(root, { ...options, schema: { module: '../schema.ts', file: 'src/schema.graphql' } })
        ).toThrow(/schema module must be inside the project/);
    });

    it('rejects an output directory that contains the schema, the manifest or all sources', () => {
        const message = /must not contain the schema, the manifest or the whole source directory/;
        const { schema } = options;
        expect(() => resolveOperationPaths(root, { schema, inProcess: { outputDirectory: 'src' } })).toThrow(message);
        expect(() => resolveOperationPaths(root, { schema, http: { outputDirectory: 'src' } })).toThrow(message);
        expect(() =>
            resolveOperationPaths(root, { schema, http: { outputDirectory: 'out', manifest: 'out/m.json' } })
        ).toThrow(message);
    });

    it('requires an output and rejects trees that overlap or share a gql module', () => {
        expect(() => resolveOperationPaths(root, { schema: 'src/schema.graphql' })).toThrow(
            /at least one output: inProcess, http or both/
        );
        for (const [inner, outer] of [
            ['src/generated/a', 'src/generated/a'],
            ['src/generated/a', 'src/generated'],
            ['src/generated', 'src/generated/a'],
        ])
            expect(() =>
                resolveOperationPaths(root, {
                    ...options,
                    inProcess: { outputDirectory: inner as string },
                    http: { outputDirectory: outer as string },
                })
            ).toThrow(/must not be the same or contain each other/);
        expect(() =>
            resolveOperationPaths(root, {
                ...options,
                inProcess: { outputDirectory: IN_PROCESS, graphqlModule: '@/gql' },
                http: { outputDirectory: HTTP, graphqlModule: '@/gql' },
            })
        ).toThrow(/graphqlModule must differ/);
    });

    it.each([
        ['inProcess', ''],
        ['inProcess', ['@/gql', '']],
        ['http', ['']],
    ])('rejects an empty graphqlModule of %s: %j', (tree, graphqlModule) => {
        expect(() =>
            resolveOperationPaths(root, {
                ...options,
                ...(tree === 'inProcess'
                    ? { inProcess: { outputDirectory: IN_PROCESS, graphqlModule } }
                    : { http: { outputDirectory: HTTP, graphqlModule } }),
            })
        ).toThrow(new RegExp(`${tree}\\.graphqlModule must not contain an empty address`));
    });

    it('rejects a gql module that both trees list, naming it', () => {
        expect(() =>
            resolveOperationPaths(root, {
                ...options,
                inProcess: { outputDirectory: IN_PROCESS, graphqlModule: ['@/a/gql', '@/shared/gql'] },
                http: { outputDirectory: HTTP, graphqlModule: ['@/shared/gql'] },
            })
        ).toThrow(/graphqlModule must differ.*"@\/shared\/gql"/);
    });

    it.each([
        ['./src/g/gql', './src/g/gql.ts'],
        ['./src/g/gql.js', './src/g/gql.ts'],
        ['./src/g/gql', './src/./x/../g/gql'],
    ])('rejects two spellings of one file in both trees, naming both: %s and %s', (inProcess, http) => {
        expect(() =>
            resolveOperationPaths(root, {
                ...options,
                inProcess: { outputDirectory: IN_PROCESS, graphqlModule: inProcess },
                http: { outputDirectory: HTTP, graphqlModule: [http] },
            })
        ).toThrow(
            new RegExp(
                `graphqlModule must differ.*"${inProcess.replace(/[./]/g, '\\$&')}" and "${http.replace(/[./]/g, '\\$&')}"`
            )
        );
    });

    it('rejects a shared gql module wherever it stands in either list', () => {
        expect(() =>
            resolveOperationPaths(root, {
                ...options,
                inProcess: { outputDirectory: IN_PROCESS, graphqlModule: ['@/a/gql', '@/shared/gql'] },
                http: { outputDirectory: HTTP, graphqlModule: ['@/b/gql', '@/shared/gql'] },
            })
        ).toThrow(/graphqlModule must differ.*"@\/shared\/gql"/);
    });

    it('keeps modules apart that merely share a prefix or look alike after normalization', () => {
        expect(() =>
            resolveOperationPaths(root, {
                ...options,
                inProcess: { outputDirectory: IN_PROCESS, graphqlModule: ['@/gql', './src/gql'] },
                http: { outputDirectory: HTTP, graphqlModule: ['@/gql-http', 'src/gql', './src/gql-http'] },
            })
        ).not.toThrow();
    });

    it('lists the gql modules of a tree in order, whether given as a string or an array', () => {
        const { trees } = resolveOperationPaths(root, {
            ...options,
            inProcess: { outputDirectory: IN_PROCESS, graphqlModule: ['@/a/gql', './src/a/gql'] },
            http: { outputDirectory: HTTP, graphqlModule: '@/b/gql' },
        });
        expect(trees.map((tree) => tree.graphqlModules)).toEqual([['@/a/gql', './src/a/gql'], ['@/b/gql']]);
    });
});

describe('generateGraphqlOperations with check', () => {
    it('lists what a run would write on an empty project and writes nothing', async () => {
        put('src/a.graphql', query('A'));
        const result = await generateGraphqlOperations(root, { ...options, check: true });
        expect(result.written.sort()).toEqual([
            `${HTTP}/A.ts`,
            `${HTTP}/gql.ts`,
            `${HTTP}/index.ts`,
            `${IN_PROCESS}/A.ts`,
            `${IN_PROCESS}/gql.ts`,
            `${IN_PROCESS}/index.ts`,
            MANIFEST,
        ]);
        expect(existsSync(join(root, IN_PROCESS))).toBe(false);
        expect(existsSync(join(root, HTTP))).toBe(false);
        expect(existsSync(join(root, MANIFEST))).toBe(false);
    });

    it('reports nothing for a project whose generated files are up to date', async () => {
        put('src/a.graphql', query('A'));
        await generateGraphqlOperations(root, options);
        const result = await generateGraphqlOperations(root, { ...options, check: true });
        expect(result.written).toEqual([]);
        expect(result.removed).toEqual([]);
    });

    it('reports a changed operation and leaves its generated file as it is', async () => {
        put('src/a.graphql', query('A'));
        await generateGraphqlOperations(root, options);
        const before = read(`${IN_PROCESS}/A.ts`);
        put('src/a.graphql', 'query A($ids: [String!]!) { products(ids: $ids) { id name } }');
        const result = await generateGraphqlOperations(root, { ...options, check: true });
        expect(result.written).toContain(`${IN_PROCESS}/A.ts`);
        expect(read(`${IN_PROCESS}/A.ts`)).toBe(before);
    });

    it('treats a file that differs only in the header year or the line endings as up to date', async () => {
        put('src/a.graphql', query('A'));
        await generateGraphqlOperations(root, options);
        const file = `${IN_PROCESS}/A.ts`;
        put(file, read(file).replace('Copyright 2026', 'Copyright 2024').replace(/\n/g, '\r\n'));
        const result = await generateGraphqlOperations(root, { ...options, check: true });
        expect(result.written).toEqual([]);
    });

    it('lists the resolver types file when it is out of date and writes nothing', async () => {
        const RESOLVER_TYPES = 'src/generated/resolver-types.ts';
        const withTypes = { ...options, resolverTypes: { file: RESOLVER_TYPES } };
        put('src/a.graphql', query('A'));
        const result = await generateGraphqlOperations(root, { ...withTypes, check: true });
        expect(result.written).toContain(RESOLVER_TYPES);
        expect(existsSync(join(root, RESOLVER_TYPES))).toBe(false);
        await generateGraphqlOperations(root, withTypes);
        put(RESOLVER_TYPES, '// stale\n');
        const stale = await generateGraphqlOperations(root, { ...withTypes, check: true });
        expect(stale.written).toContain(RESOLVER_TYPES);
        expect(read(RESOLVER_TYPES)).toBe('// stale\n');
    });

    it('reports a generated module without an operation as removed and keeps the file', async () => {
        put('src/a.graphql', query('A'));
        await generateGraphqlOperations(root, options);
        rmSync(join(root, 'src/a.graphql'));
        const result = await generateGraphqlOperations(root, { ...options, check: true });
        expect(result.removed.sort()).toEqual([`${HTTP}/A.ts`, `${IN_PROCESS}/A.ts`]);
        expect(existsSync(join(root, IN_PROCESS, 'A.ts'))).toBe(true);
        expect(existsSync(join(root, HTTP, 'A.ts'))).toBe(true);
    });
});

describe('effect types', () => {
    const EFFECT_TYPES = 'src/generated/effect-types.ts';
    const HANDLERS = 'src/effects.server.ts';
    const withEffectTypes = (effectTypes: GraphqlOperationsOptions['effectTypes']) => ({ ...options, effectTypes });
    const configured = withEffectTypes({
        file: EFFECT_TYPES,
        handlers: { module: HANDLERS, export: 'effectHandlers' },
    });

    beforeEach(() => {
        put(
            HANDLERS,
            `import type { Basket } from '@/scapi';\nexport const effectHandlers = { basket: (c, basket: Basket) => undefined };`
        );
    });

    it('writes GraphqlEffects, read from the handlers, with the header of generated files', async () => {
        const result = await generateGraphqlOperations(root, configured);
        expect(result.written).toContain(EFFECT_TYPES);
        const text = read(EFFECT_TYPES);
        expect(text).toContain('Copyright 2026 Salesforce, Inc.');
        expect(text).toContain("import type { Basket } from '@/scapi';");
        expect(text).toContain('export interface GraphqlEffects {\n    basket: Basket;\n}');
        expect(result.effectSources).toEqual([join(root, HANDLERS)]);
    });

    it('writes no effect types when the option is omitted', async () => {
        const result = await generateGraphqlOperations(root, options);
        expect(result.written.some((file) => file.includes('effect-types'))).toBe(false);
        expect(existsSync(join(root, EFFECT_TYPES))).toBe(false);
    });

    it('leaves a file that is up to date alone and rewrites one that changed', async () => {
        await generateGraphqlOperations(root, configured);
        expect((await generateGraphqlOperations(root, configured)).written).not.toContain(EFFECT_TYPES);
        put(HANDLERS, `export const effectHandlers = { basket: (c, basket: string) => undefined };`);
        expect((await generateGraphqlOperations(root, configured)).written).toContain(EFFECT_TYPES);
        expect(read(EFFECT_TYPES)).toContain('basket: string;');
    });

    it('lists the file when it is out of date and writes nothing', async () => {
        const missing = await generateGraphqlOperations(root, { ...configured, check: true });
        expect(missing.written).toContain(EFFECT_TYPES);
        expect(existsSync(join(root, EFFECT_TYPES))).toBe(false);
        await generateGraphqlOperations(root, configured);
        put(EFFECT_TYPES, '// stale\n');
        const stale = await generateGraphqlOperations(root, { ...configured, check: true });
        expect(stale.written).toContain(EFFECT_TYPES);
        expect(read(EFFECT_TYPES)).toBe('// stale\n');
        await generateGraphqlOperations(root, configured);
        expect((await generateGraphqlOperations(root, { ...configured, check: true })).written).toEqual([]);
    });

    it('reports a handler it cannot read', async () => {
        put(HANDLERS, `export const effectHandlers = { basket: (c, basket) => undefined };`);
        await expect(generateGraphqlOperations(root, configured)).rejects.toThrow(
            /Effect "basket": the payload parameter needs a type annotation/
        );
    });

    it('does not scan the file for operations', async () => {
        put(
            EFFECT_TYPES,
            "import { gql } from '@/gql';\nexport const x = gql('query X($ids: [String!]!) { products(ids: $ids) { id } }');"
        );
        const result = await generateGraphqlOperations(root, {
            ...configured,
            inProcess: { outputDirectory: IN_PROCESS, graphqlModule: '@/gql' },
        });
        expect(result.operations).toEqual([]);
    });

    it('resolves the file and the handlers module against the project root', () => {
        const paths = resolveOperationPaths(root, configured);
        expect(paths.effectTypes).toBe(join(root, EFFECT_TYPES));
        expect(paths.effectHandlers).toBe(join(root, HANDLERS));
        expect(resolveOperationPaths(root, options).effectTypes).toBeUndefined();
    });

    it('rejects paths outside the project', () => {
        expect(() =>
            resolveOperationPaths(
                root,
                withEffectTypes({ file: '../types.ts', handlers: { module: HANDLERS, export: 'h' } })
            )
        ).toThrow(/effectTypes\.file must be inside the project/);
        expect(() =>
            resolveOperationPaths(
                root,
                withEffectTypes({ file: EFFECT_TYPES, handlers: { module: '../h.ts', export: 'h' } })
            )
        ).toThrow(/effectTypes\.handlers\.module must be inside the project/);
    });

    it('rejects a file that is another generated file, an input or inside an output directory', () => {
        const message =
            /effectTypes\.file must not be the schema, the schema module, the manifest, the resolver types file or the handlers module, nor inside an output directory/;
        const handlers = { module: HANDLERS, export: 'effectHandlers' };
        for (const file of [
            `${IN_PROCESS}/effects.ts`,
            `${HTTP}/x/effects.ts`,
            'src/schema.graphql',
            MANIFEST,
            HANDLERS,
        ])
            expect(() => resolveOperationPaths(root, withEffectTypes({ file, handlers }))).toThrow(message);
        expect(() =>
            resolveOperationPaths(root, {
                ...withEffectTypes({ file: 'src/schema.ts', handlers }),
                schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
            })
        ).toThrow(message);
        expect(() =>
            resolveOperationPaths(root, {
                ...withEffectTypes({ file: 'src/resolvers.ts', handlers }),
                resolverTypes: { file: 'src/resolvers.ts' },
            })
        ).toThrow(message);
    });
});
