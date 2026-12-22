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
import { CodegenContext, generate } from '@graphql-codegen/cli';
import type { Types } from '@graphql-codegen/plugin-helpers';
import { parse, print, visit } from 'graphql';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { inlineOperations } from './codegen-loader';
import presetDefault, {
    preset,
    removeStaleModules,
    toSources,
    type GraphqlOperationsPresetConfig,
} from './codegen-preset';
import { generateGraphqlOperations } from './generate';
import { DEFAULT_SCALAR_TYPES } from './operation-shape';

const MODULE = '@/graphql/generated/gql';

const SCHEMA = `
    directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
    scalar DateTime
    type Product { id: ID! name: String price: Float released: DateTime }
    type Query { product(id: ID!): Product products(ids: [String!]!): [Product!]! }
`;

/** The generator options both pipelines get; the schema's custom scalar needs a mapping. */
const SHARED = { copyrightYear: 2026, scalars: { ...DEFAULT_SCALAR_TYPES, DateTime: 'string' } };
const OPTIONS = { ...SHARED, transport: 'in-process' as const };
const HTTP_OPTIONS = { ...SHARED, transport: 'http' as const };

let root: string;

function put(path: string, text: string) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
}

/** The path with POSIX separators, which is how the expectations spell it on every platform. */
const posixPath = (path: string) => path.split(sep).join('/');

/** The text of every file below `directory`, keyed by its path relative to it. */
function readTree(directory: string): Record<string, string> {
    return Object.fromEntries(
        readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => {
                const file = join(entry.parentPath, entry.name);
                return [posixPath(relative(join(root, directory), file)), readFileSync(file, 'utf8')];
            })
    );
}

/** Runs Codegen without writing and returns the outputs as the preset describes them. */
async function generateOutputs(presetConfig: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return (await generate(
        {
            cwd: root,
            schema: 'schema.graphql',
            documents: ['src/**/*.graphql', inlineOperations({ graphqlModule: MODULE })],
            generates: { 'generated/codegen/': { preset, presetConfig } },
            silent: true,
            ...extra,
        },
        false
    )) as { filename: string; content: string; contentComparison?: string }[];
}

/** Runs Codegen without writing and returns the files keyed by path relative to the project root. */
async function runCodegen(presetConfig: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const outputs = await generateOutputs(presetConfig, extra);
    return Object.fromEntries(
        outputs.map((file) => [posixPath(relative(root, resolve(root, file.filename))), file.content])
    );
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'codegen-preset-'));
    put('schema.graphql', SCHEMA);
    put('src/fragments.graphql', 'fragment ProductBasics on Product { id name }');
    put(
        'src/product.graphql',
        'query Product($id: ID!, $later: Boolean!) { product(id: $id) { ...ProductBasics price ... @defer(if: $later) { released } } }'
    );
    put(
        'src/search.tsx',
        `import { gql, graphql } from '${MODULE}';

export const Search = gql('query Search($ids: [String!]!) { products(ids: $ids) @stream(initialCount: 1) { id name } }');
export const Names = graphql(\`
    query Names($ids: [String!]!) { products(ids: $ids) { name } }
\`);
`
    );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('codegen preset', () => {
    it('writes exactly what the generator writes from the same sources, schema and options', async () => {
        const direct = { schema: 'schema.graphql', sourceDirectory: 'src', ...SHARED };
        await generateGraphqlOperations(root, {
            ...direct,
            inProcess: { outputDirectory: 'generated/direct/in-process', graphqlModule: MODULE },
        });
        await generateGraphqlOperations(root, {
            ...direct,
            http: {
                outputDirectory: 'generated/direct/http',
                graphqlModule: MODULE,
                manifest: 'generated/direct.json',
            },
        });
        const inProcess = readTree('generated/direct/in-process');
        const http = readTree('generated/direct/http');
        const manifest = readFileSync(join(root, 'generated/direct.json'), 'utf8');

        expect(Object.keys(inProcess).sort()).toEqual(['Names.ts', 'Product.ts', 'Search.ts', 'gql.ts', 'index.ts']);
        expect(Object.keys(http).sort()).toEqual(['Names.ts', 'Product.ts', 'Search.ts', 'gql.ts', 'index.ts']);
        expect(await runCodegen({ ...OPTIONS })).toEqual(
            Object.fromEntries(Object.entries(inProcess).map(([name, text]) => [`generated/codegen/${name}`, text]))
        );
        expect(await runCodegen({ ...HTTP_OPTIONS, manifest: 'generated/codegen.json' })).toEqual({
            ...Object.fromEntries(Object.entries(http).map(([name, text]) => [`generated/codegen/${name}`, text])),
            'generated/codegen.json': manifest,
        });
    });

    it('has Codegen compare every output with the file on disk, so a module removed as stale is written again', async () => {
        const outputs = await generateOutputs({ ...HTTP_OPTIONS, manifest: 'generated/codegen.json' });
        expect(outputs.length).toBeGreaterThan(1);
        expect(outputs.map((output) => output.contentComparison)).toEqual(outputs.map(() => 'disk'));
    });

    it('omits the manifest unless a path is configured', async () => {
        const files = await runCodegen({ ...HTTP_OPTIONS });
        expect(Object.keys(files).filter((file) => file.endsWith('.json'))).toEqual([]);
        expect(Object.keys(files)).toContain('generated/codegen/Product.ts');
    });

    it('passes the type-import module on to the generated files', async () => {
        const files = await runCodegen({ ...OPTIONS, typesModule: '@/runtime/graphql' });
        expect(files['generated/codegen/Product.ts']).toContain('from "@/runtime/graphql"');
    });

    it.each([
        ['without a transport', { ...SHARED }, /transport must be "http" or "in-process", received undefined/],
        ['with an unknown transport', { ...SHARED, transport: 'ws' }, /received "ws"/],
        [
            'with a manifest for the in-process tree',
            { ...OPTIONS, manifest: 'generated/codegen.json' },
            /manifest belongs to the "http" transport/,
        ],
        [
            'with a types module for the http tree',
            { ...HTTP_OPTIONS, typesModule: '@/types' },
            /typesModule belongs to the "in-process" transport/,
        ],
    ])('rejects a preset config %s', async (_name, presetConfig, message) => {
        await expect(runCodegen(presetConfig)).rejects.toThrow(message);
    });

    it('warns about the operations the in-process output cannot hold and keeps them in the http output', async () => {
        put(
            'src/shape.graphql',
            'query Shape { products(ids: []) { id } product(id: "1") { id } ... @defer { product(id: "1") { name } } }'
        );
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const inProcess = await runCodegen({ ...OPTIONS });
            expect(Object.keys(inProcess)).not.toContain('generated/codegen/Shape.ts');
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(
                    /^GraphQL operations: Shape \(.*src[\\/]shape\.graphql\) is not in the in-process output: .*@defer/
                )
            );
            warn.mockClear();
            const http = await runCodegen({ ...HTTP_OPTIONS });
            expect(Object.keys(http)).toContain('generated/codegen/Shape.ts');
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it('skips an inline operation the in-process output cannot hold, because the preset does not know which gql module it came from', async () => {
        put(
            'src/merged.ts',
            `import { gql } from '${MODULE}';

export const Merged = gql('query Merged { products(ids: []) { id } product(id: "1") { id } ... @defer { product(id: "1") { name } } }');
`
        );
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const inProcess = await runCodegen({ ...OPTIONS });
            expect(Object.keys(inProcess)).not.toContain('generated/codegen/Merged.ts');
            expect(inProcess['generated/codegen/gql.ts']).not.toContain('Merged');
            expect(inProcess['generated/codegen/gql.ts']).toContain('typeof SearchDocument');
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(
                    /^GraphQL operations: Merged \(.*src[\\/]merged\.ts\) is not in the in-process output: /
                )
            );
            const http = await runCodegen({ ...HTTP_OPTIONS });
            expect(Object.keys(http)).toContain('generated/codegen/Merged.ts');
            expect(http['generated/codegen/gql.ts']).toContain('typeof MergedDocument');
        } finally {
            warn.mockRestore();
        }
    });

    it('works without inline operations', async () => {
        const files = await runCodegen({ ...OPTIONS }, { documents: ['src/**/*.graphql'] });
        expect(Object.keys(files).sort()).toEqual([
            'generated/codegen/Product.ts',
            'generated/codegen/gql.ts',
            'generated/codegen/index.ts',
        ]);
    });

    it('fails with the document, the operation and the reason when a document does not validate', async () => {
        put('src/broken.graphql', 'query Broken { product(id: "1") { nope } }');
        await expect(runCodegen({ ...OPTIONS })).rejects.toThrow(
            /src\/broken\.graphql: Broken: Cannot query field "nope"/
        );
    });

    it('is the default export, which is how Codegen picks a preset out of a module', () => {
        expect(presetDefault).toBe(preset);
    });
});

/** Removes every field that carries `@client`, as a transform for fields the server does not know. */
const dropClientFields: Types.DocumentTransformObject = {
    transform: ({ documents }) =>
        documents.map((file) => ({
            ...file,
            document: file.document && visit(file.document, { Field: (node) => (isClient(node) ? null : undefined) }),
        })),
};
const isClient = (node: { directives?: ReadonlyArray<{ name: { value: string } }> }) =>
    node.directives?.some((directive) => directive.name.value === 'client') ?? false;

describe('document transforms', () => {
    beforeEach(() => {
        put('src/local.graphql', 'query Local($id: ID!) { product(id: $id) { id selected @client } }');
        put(
            'src/local.tsx',
            `import { gql } from '${MODULE}';\nexport const Inline = gql('query Inline { products(ids: []) { id picked @client } }');\n`
        );
    });

    it('generates from the transformed documents, which would not validate otherwise', async () => {
        await expect(runCodegen({ ...OPTIONS })).rejects.toThrow(/src\/local\.graphql: Local: .*selected/);

        const files = await runCodegen({ ...OPTIONS }, withTransforms([dropClientFields]));

        expect(Object.keys(files)).toEqual(
            expect.arrayContaining(['generated/codegen/Local.ts', 'generated/codegen/Inline.ts'])
        );
        expect(files['generated/codegen/Local.ts']).toContain('"value":"product"');
        expect(files['generated/codegen/Local.ts']).not.toContain('selected');
        expect(files['generated/codegen/Inline.ts']).not.toContain('picked');
    });

    it('keeps the literal of an inline call as the overload, so the build still finds it', async () => {
        const files = await runCodegen({ ...OPTIONS }, withTransforms([dropClientFields]));

        expect(files['generated/codegen/gql.ts']).toContain(
            `gql(source: ${JSON.stringify('query Inline { products(ids: []) { id picked @client } }')}): typeof InlineDocument`
        );
    });

    it('keeps the literal of an inline call when a transform rewrites the source text as well', async () => {
        const reprint: Types.DocumentTransformObject = {
            transform: async (options) =>
                (await dropClientFields.transform(options)).map((file) => ({
                    ...file,
                    rawSDL: file.document && print(file.document),
                })),
        };

        const files = await runCodegen({ ...OPTIONS }, withTransforms([reprint]));

        expect(files['generated/codegen/gql.ts']).toContain(
            `gql(source: ${JSON.stringify('query Inline { products(ids: []) { id picked @client } }')}): typeof InlineDocument`
        );
    });

    it('reports an error in an inline call that a transform left alone with its line and column', async () => {
        put(
            'src/bad.tsx',
            `import { gql } from '${MODULE}';\n\nexport const Bad = gql('query Bad { products(ids: []) { zzz } }');\n`
        );

        await expect(runCodegen({ ...OPTIONS }, withTransforms([dropClientFields]))).rejects.toThrow(
            /src\/bad\.tsx:3: Bad: Cannot query field "zzz" on type "Product"\. \(line 3, column \d+\)/
        );
    });

    it('reports an error in a .graphql document a transform changed with the position the node kept', async () => {
        put('src/local.graphql', 'query Local($id: ID!) {\n  product(id: $id) { zzz selected @client }\n}');

        await expect(runCodegen({ ...OPTIONS }, withTransforms([dropClientFields]))).rejects.toThrow(
            /src\/local\.graphql: Local: Cannot query field "zzz" on type "Product"\. \(line 2, column 22\)/
        );
    });

    it('pairs each document with its own text when two inline calls share a line, with or without transforms', async () => {
        rmSync(join(root, 'src/local.graphql'));
        rmSync(join(root, 'src/local.tsx'));
        put(
            'src/pair.tsx',
            `import { gql } from '${MODULE}';\nexport const [A, B] = [gql('query PairA { products(ids: []) { id } }'), gql('query PairB { products(ids: []) { name } }')];\n`
        );
        const overloads = (files: Record<string, string>) =>
            (files['generated/codegen/gql.ts'] ?? '').split('\n').filter((line) => line.includes('typeof Pair'));

        const plain = overloads(await runCodegen({ ...OPTIONS }));
        const transformed = overloads(await runCodegen({ ...OPTIONS }, withTransforms([dropClientFields])));

        expect(plain).toEqual([
            `export function gql(source: ${JSON.stringify('query PairA { products(ids: []) { id } }')}): typeof PairADocument;`,
            `export function gql(source: ${JSON.stringify('query PairB { products(ids: []) { name } }')}): typeof PairBDocument;`,
        ]);
        expect(transformed).toEqual(plain);
    });

    it('takes the change of a transform that edits the documents in place', async () => {
        const inPlace: Types.DocumentTransformObject = {
            transform: ({ documents }) => {
                for (const file of documents) {
                    if (file.document)
                        file.document = visit(file.document, { Field: (node) => (isClient(node) ? null : undefined) });
                }
                return documents;
            },
        };

        const files = await runCodegen({ ...OPTIONS }, withTransforms([inPlace]));

        expect(files['generated/codegen/Local.ts']).not.toContain('selected');
    });

    it('writes what the generator writes for documents that need no transform', async () => {
        put('src/local.graphql', 'query Local($id: ID!) { product(id: $id) { id } }');
        put(
            'src/local.tsx',
            `import { gql } from '${MODULE}';\nexport const Inline = gql('query Inline { products(ids: []) { id } }');\n`
        );

        const identity: Types.DocumentTransformObject = {
            transform: ({ documents }) => documents.map((d) => ({ ...d })),
        };

        expect(await runCodegen({ ...OPTIONS }, withTransforms([identity]))).toEqual(await runCodegen({ ...OPTIONS }));
    });

    it('drops the operations of documents a transform removes and takes those it adds', async () => {
        const reshape: Types.DocumentTransformObject = {
            transform: ({ documents }) => [
                ...documents.filter((file) => !file.location?.endsWith('local.graphql')),
                { location: 'virtual/Extra.graphql', document: parse('query Extra { products(ids: []) { name } }') },
            ],
        };

        const files = await runCodegen({ ...OPTIONS }, withTransforms([reshape], { documents: ['src/**/*.graphql'] }));

        expect(Object.keys(files).sort()).toEqual([
            'generated/codegen/Extra.ts',
            'generated/codegen/Product.ts',
            'generated/codegen/gql.ts',
            'generated/codegen/index.ts',
        ]);
    });
});

describe('document transforms as Codegen hands them to the preset', () => {
    const schema = parse(SCHEMA);
    const document = (rawSDL: string) => ({ location: 'src/a.graphql', rawSDL, document: parse(rawSDL) });
    const configured = (
        name: string,
        transform: Types.DocumentTransformFunction,
        config?: object
    ): Types.ConfiguredDocumentTransform => ({ name, transformObject: { transform }, config });
    const build = (args: Partial<Types.PresetFnArgs<GraphqlOperationsPresetConfig>>) =>
        preset.buildGeneratesSection({
            baseOutputDir: 'generated/',
            presetConfig: OPTIONS,
            plugins: [],
            schema,
            documents: [document('query A { products(ids: []) { id } }')],
            config: {},
            pluginMap: {},
            ...args,
        });

    it('runs them in order, each on the result of the previous, with the schema and the plugin context', async () => {
        const seen: unknown[] = [];
        const first = configured('first', (options) => {
            seen.push(options.schema, options.pluginContext);
            return [document('query B { products(ids: []) { name } }')];
        });
        const second = configured('second', ({ documents }) => {
            seen.push(documents.map((file) => file.rawSDL));
            return documents;
        });
        const pluginContext = { shared: true };

        const outputs = await build({ documentTransforms: [first, second], pluginContext });

        expect(seen).toEqual([schema, pluginContext, ['query B { products(ids: []) { name } }']]);
        expect(outputs.map((output) => posixPath(output.filename))).toContain('generated/B.ts');
        expect(outputs.map((output) => posixPath(output.filename))).not.toContain('generated/A.ts');
    });

    it('hands each transform the output config merged with its own, and an empty config when it has none', async () => {
        const configs: unknown[] = [];
        const record = (name: string, config?: object) =>
            configured(name, (options) => (configs.push(options.config), options.documents), config);

        await build({
            config: { shared: 1, both: 'output' },
            documentTransforms: [record('with', { both: 'own', own: 2 }), record('without')],
        });

        expect(configs).toEqual([{ shared: 1, both: 'own', own: 2 }, {}]);
    });

    it('names the transform that failed', async () => {
        const failing = configured('broken', () => {
            throw new Error('no good');
        });

        await expect(build({ documentTransforms: [failing] })).rejects.toThrow(
            /DocumentTransform "broken" failed:\s+no good/
        );
    });

    it('reports a thrown value that is not an error by its text', async () => {
        const failing = configured('odd', () => {
            // A transform written in plain JavaScript can throw any value.
            // oxlint-disable-next-line @typescript-eslint/only-throw-error
            throw 'plain text';
        });

        await expect(build({ documentTransforms: [failing] })).rejects.toThrow(
            /DocumentTransform "odd" failed:\s+plain text/
        );
    });

    it('does not run a transform when there are no documents', async () => {
        const transform = configured('unused', () => {
            throw new Error('ran');
        });

        await expect(build({ documents: [], documentTransforms: [transform] })).resolves.toBeDefined();
    });

    it('generates the module of a document that a transform adds without source text', async () => {
        const add = configured('add', () => [
            { location: 'src/b.graphql', document: parse('query B { products(ids: []) { name } }') },
        ]);

        const outputs = await build({ documentTransforms: [add] });

        expect(outputs.find((output) => posixPath(output.filename) === 'generated/B.ts')).toBeDefined();
    });
});

/** Codegen options that run `transforms` on the documents of the output. */
function withTransforms(transforms: Types.DocumentTransformObject[], extra: Record<string, unknown> = {}) {
    return {
        generates: {
            'generated/codegen/': { preset, presetConfig: OPTIONS, documentTransforms: transforms },
        },
        ...extra,
    };
}

describe('removeStaleModules', () => {
    /** The project root is the working directory, as it is for the Codegen CLI; the hook resolves paths against it. */
    let previousCwd: string;
    beforeEach(() => {
        previousCwd = process.cwd();
        process.chdir(root);
    });
    afterEach(() => process.chdir(previousCwd));

    /** Runs Codegen for real with the hook set on the output; `mode` picks a write, a dry run or `--check`. */
    async function run(mode: 'write' | 'dry' | 'check') {
        const config = {
            schema: 'schema.graphql',
            documents: ['src/**/*.graphql', inlineOperations({ graphqlModule: MODULE })],
            generates: {
                'generated/codegen/': {
                    preset,
                    presetConfig: OPTIONS,
                    hooks: { afterOneFileWrite: removeStaleModules },
                },
            },
            silent: true,
        };
        if (mode === 'check') {
            const context = new CodegenContext({ config });
            context.enableCheckMode();
            await generate(context, true);
        } else {
            await generate(config, mode === 'write');
        }
    }

    const stale = () => existsSync(join(root, 'generated/codegen/Names.ts'));

    it('deletes the module of a removed operation after a run that writes, and keeps the others', async () => {
        await run('write');
        expect(stale()).toBe(true);
        put(
            'src/search.tsx',
            `import { gql } from '${MODULE}';\nexport const Search = gql('query Search { products(ids: []) { id } }');\n`
        );
        await run('write');
        expect(stale()).toBe(false);
        expect(Object.keys(readTree('generated/codegen')).sort()).toEqual([
            'Product.ts',
            'Search.ts',
            'gql.ts',
            'index.ts',
        ]);
    });

    it('writes a module again that returns after it was deleted', async () => {
        await run('write');
        const original = readFileSync(join(root, 'generated/codegen/Names.ts'), 'utf8');
        const search = readFileSync(join(root, 'src/search.tsx'), 'utf8');
        put(
            'src/search.tsx',
            `import { gql } from '${MODULE}';\nexport const Search = gql('query Search { products(ids: []) { id } }');\n`
        );
        await run('write');
        put('src/search.tsx', search);
        await run('write');
        expect(readFileSync(join(root, 'generated/codegen/Names.ts'), 'utf8')).toBe(original);
    });

    it('keeps hand-written files next to the generated modules', async () => {
        await run('write');
        put('generated/codegen/Mine.ts', 'export const mine = 1;\n');
        put(
            'src/search.tsx',
            `import { gql } from '${MODULE}';\nexport const Search = gql('query Search { products(ids: []) { id } }');\n`
        );
        await run('write');
        expect(existsSync(join(root, 'generated/codegen/Mine.ts'))).toBe(true);
    });

    it('deletes nothing in a dry run or in check mode', async () => {
        await run('write');
        put(
            'src/search.tsx',
            `import { gql } from '${MODULE}';\nexport const Search = gql('query Search { products(ids: []) { id } }');\n`
        );
        await run('dry');
        expect(stale()).toBe(true);
        await run('check');
        expect(stale()).toBe(true);
    });

    it('ignores a file in a directory the preset has not generated', () => {
        put('other/Old.ts', '/**\n * Generated from the GraphQL operation documents; do not edit this file.\n */\n');
        removeStaleModules(join(root, 'other/index.ts'));
        expect(existsSync(join(root, 'other/Old.ts'))).toBe(true);
    });
});

describe('removeStaleModules with a Codegen cwd that is not the process working directory', () => {
    it('does not fail the run and leaves the written files in place', async () => {
        expect(resolve(process.cwd())).not.toBe(resolve(root));
        await generate(
            {
                cwd: root,
                schema: 'schema.graphql',
                documents: ['src/**/*.graphql'],
                generates: {
                    'generated/codegen/': {
                        preset,
                        presetConfig: OPTIONS,
                        hooks: { afterOneFileWrite: removeStaleModules },
                    },
                },
                silent: true,
            },
            true
        );
        expect(existsSync(join(root, 'generated/codegen/index.ts'))).toBe(true);
    });
});

describe('toSources', () => {
    it('turns a file document into a source of its project-relative POSIX path', () => {
        expect(toSources([{ location: join(root, 'src/a.graphql'), rawSDL: 'query A { a }' }], root)).toEqual([
            { file: 'src/a.graphql', text: 'query A { a }' },
        ]);
    });

    it('turns a located inline document into an inline source with its line', () => {
        expect(toSources([{ location: 'src/a.ts:12', rawSDL: 'query A { a }' }], root)).toEqual([
            { file: 'src/a.ts', text: 'query A { a }', line: 12, inline: true },
        ]);
        expect(toSources([{ location: join(root, 'src/a.ts:3'), rawSDL: 'query A { a }' }], root)).toEqual([
            { file: 'src/a.ts', text: 'query A { a }', line: 3, inline: true },
        ]);
    });

    it('passes on the document of a document that a transform replaced, and only that', () => {
        const document = parse('query A { a }');

        expect(toSources([{ location: 'src/a.ts:3', rawSDL: 'query A { a }', document }], root)).toEqual([
            { file: 'src/a.ts', text: 'query A { a }', line: 3, inline: true, document },
        ]);
        const [source] = toSources([{ location: 'src/a.ts:3', rawSDL: 'query A { a }' }], root);
        expect(source).not.toHaveProperty('document');
    });

    it('skips documents without a location or source text', () => {
        expect(toSources([{ rawSDL: 'query A { a }' }, { location: 'src/a.graphql' }, {}], root)).toEqual([]);
    });

    it('defaults to the process working directory', () => {
        const absolute = join(process.cwd(), 'src/a.graphql');
        expect(toSources([{ location: absolute, rawSDL: 'query A { a }' }])).toEqual([
            { file: 'src/a.graphql', text: 'query A { a }' },
        ]);
    });
});
