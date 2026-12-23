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
/** @sfdc-extension-file SFDC_EXT_GRAPHQL_SCHEMA */
/**
 * The build chain of the `gql` placeholder on the fixture schema: generate (a `.graphql` file plus an inline call) ->
 * Vite transform -> the generated operation runs against the fixture GraphQL. A real Vite build runs in a child
 * process, because esbuild cannot run in the jsdom test environment.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { experimentalExecuteIncrementally, parse, print, printSchema } from 'graphql';
import { graphqlOperationsPlugin } from '@salesforce/storefront-next-dev/graphql';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestGraphql, extensions, post, query } from '@/graphql/__fixtures__/harness';
import { FileItemsFetch, InlineItemFetch } from '@/graphql/__fixtures__/operations/generated/http/index';
import { createGraphqlSchema } from '@/graphql/schema/schema.server';

vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const IN_PROCESS_MODULE = '@/gen/in-process/gql';
const HTTP_MODULE = '@/gen/http/gql';
const INLINE = 'query InlineItem { alphaItem { id tag } }';
const HTTP_INLINE = 'query HttpInline { alphaItem { id } }';
const FILE = 'query FileItems { alphaItems { id } }';

describe('gql build chain on the fixture schema', () => {
    let root: string;
    let manifest: Array<{ id: string; name: string; document: string }>;
    let transformed: string;
    let transformedHttp: string;

    const options = () => ({
        schema: 'schema.graphql',
        inProcess: { outputDirectory: 'src/gen/in-process', graphqlModule: IN_PROCESS_MODULE },
        http: { outputDirectory: 'src/gen/http', manifest: 'persisted.json', graphqlModule: HTTP_MODULE },
    });

    beforeAll(async () => {
        root = mkdtempSync(join(tmpdir(), 'sfnext-gql-'));
        mkdirSync(join(root, 'src'), { recursive: true });
        writeFileSync(join(root, 'schema.graphql'), printSchema(createGraphqlSchema(extensions)));
        writeFileSync(join(root, 'src/file.graphql'), FILE);
        const pageFile = join(root, 'src/page.ts');
        const httpPageFile = join(root, 'src/http-page.ts');
        writeFileSync(
            pageFile,
            `import { gql } from '${IN_PROCESS_MODULE}';\nexport const doc = gql(\`${INLINE}\`);\n`
        );
        writeFileSync(
            httpPageFile,
            `import { gql } from '${HTTP_MODULE}';\nexport const doc = gql(\`${HTTP_INLINE}\`);\n`
        );

        const plugin = graphqlOperationsPlugin(options());
        (plugin.configResolved as (config: unknown) => void)({ root, resolve: { alias: [] } });
        await (plugin.buildStart as () => Promise<void>).call({});
        manifest = JSON.parse(readFileSync(join(root, 'persisted.json'), 'utf8'));
        const transform = (file: string) =>
            (plugin.transform as (code: string, id: string) => { code: string } | null)(
                readFileSync(file, 'utf8'),
                file
            )?.code ?? '';
        transformed = transform(pageFile);
        transformedHttp = transform(httpPageFile);
    });

    afterAll(() => rmSync(root, { recursive: true, force: true }));

    test('the manifest is the union of the .graphql file and the inline calls of both trees', () => {
        expect(manifest.map((entry) => entry.name).sort()).toEqual(['FileItems', 'HttpInline', 'InlineItem']);
    });

    test('the transform replaces each call with the document import of the tree its gql module belongs to', () => {
        expect(transformed).toContain('import { InlineItemDocument } from "./gen/in-process/InlineItem"');
        expect(transformed).toContain('export const doc = InlineItemDocument;');
        expect(transformed).not.toContain('gql(');
        expect(transformedHttp).toContain('import { HttpInlineDocument } from "./gen/http/HttpInline"');
        expect(transformedHttp).not.toContain('gql(');
        for (const tree of ['in-process', 'http']) {
            expect(existsSync(join(root, `src/gen/${tree}/InlineItem.ts`))).toBe(true);
            expect(existsSync(join(root, `src/gen/${tree}/HttpInline.ts`))).toBe(true);
        }
    });

    test('both generated operations run against the fixture GraphQL', async () => {
        const text = (name: string) => manifest.find((entry) => entry.name === name)?.document as string;
        const { gql: server } = createTestGraphql();

        expect(await query(server, text('InlineItem'))).toEqual({
            data: { alphaItem: { id: 'a1', tag: 'alpha:a1' } },
        });
        expect(await query(server, text('FileItems'))).toEqual({
            data: { alphaItems: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] },
        });
        for (const tree of ['in-process', 'http'])
            expect(readFileSync(join(root, `src/gen/${tree}/InlineItem.ts`), 'utf8')).toContain(
                'export const InlineItemDocument'
            );
    });

    test('the committed generated modules carry the same documents and run', async () => {
        const { gql: server } = createTestGraphql();

        expect(InlineItemFetch.query).toBe(manifest.find((entry) => entry.name === 'InlineItem')?.document);
        expect((await query(server, FileItemsFetch.query)).data).toEqual({
            alphaItems: [
                { id: 'a1', tag: 'alpha:a1' },
                { id: 'a2', tag: 'alpha:a2' },
                { id: 'a3', tag: 'alpha:a3' },
            ],
        });
        expect((await query(server, InlineItemFetch.query)).data).toEqual({ alphaItem: { id: 'a1', tag: 'alpha:a1' } });
    });

    test('persisted mode built from the manifest runs both and refuses anything else', async () => {
        const { gql: server } = createTestGraphql({
            persistedOperations: Object.fromEntries(manifest.map((entry) => [entry.id, entry.document])),
        });
        const idOf = (name: string) => manifest.find((entry) => entry.name === name)?.id as string;
        const byId = (id: string) =>
            post(
                server,
                undefined as unknown as string,
                {},
                { extensions: { persistedQuery: { version: 1, sha256Hash: id } } }
            );

        expect((await (await byId(idOf('InlineItem'))).json()).data).toEqual({
            alphaItem: { id: 'a1', tag: 'alpha:a1' },
        });
        expect((await (await byId(idOf('FileItems'))).json()).data).toEqual({
            alphaItems: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
        });
        const unknown = await (await byId('0'.repeat(64))).json();
        expect(unknown.data).toBeUndefined();
        expect(unknown.errors).toHaveLength(1);
        const rawText = await (await post(server, '{ alphaMarker }')).json();
        expect(rawText.data ?? null).toBeNull();
    });
});

describe('gql in a real Vite build', () => {
    let root: string;

    beforeAll(() => {
        // macOS temp directories are reached through a symlink, Vite ids are real paths; the plugin must cope.
        root = mkdtempSync(join(tmpdir(), 'sfnext-gql-build-'));
        mkdirSync(join(root, 'src'), { recursive: true });
        writeFileSync(join(root, 'schema.graphql'), printSchema(createGraphqlSchema(extensions)));
        writeFileSync(
            join(root, 'src/page.ts'),
            `import { gql } from '${IN_PROCESS_MODULE}';\nexport const doc = gql(\`${INLINE}\`);\n`
        );
    });

    afterAll(() => rmSync(root, { recursive: true, force: true }));

    test('replaces the call so the bundle holds the generated document and no placeholder', async () => {
        const script = `
            import { build } from 'vite';
            import { graphqlOperationsPlugin } from '@salesforce/storefront-next-dev/graphql';
            await build({
                root: ${JSON.stringify(root)},
                configFile: false,
                logLevel: 'silent',
                plugins: [graphqlOperationsPlugin({
                    schema: 'schema.graphql',
                    inProcess: { outputDirectory: 'src/gen/in-process', graphqlModule: ${JSON.stringify(IN_PROCESS_MODULE)} },
                    http: { outputDirectory: 'src/gen/http', manifest: 'persisted.json' },
                })],
                build: {
                    ssr: 'src/page.ts',
                    outDir: 'dist',
                    minify: false,
                    rollupOptions: { output: { format: 'esm', entryFileNames: 'page.mjs' } },
                },
            });
        `;
        execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
            cwd: resolve(import.meta.dirname, '..'),
            stdio: 'pipe',
        });

        const bundle = readFileSync(join(root, 'dist/page.mjs'), 'utf8');
        expect(bundle).not.toContain('was not replaced at build time');
        const loaded = execFileSync(
            process.execPath,
            [
                '--input-type=module',
                '--eval',
                `const { doc } = await import(${JSON.stringify(pathToFileURL(join(root, 'dist/page.mjs')).href)}); console.log(JSON.stringify(doc));`,
            ],
            { encoding: 'utf8' }
        );
        const doc = JSON.parse(loaded) as ReturnType<typeof parse>;
        const manifest = JSON.parse(readFileSync(join(root, 'persisted.json'), 'utf8')) as Array<{
            name: string;
            document: string;
        }>;
        expect(print(doc)).toBe(manifest.find((entry) => entry.name === 'InlineItem')?.document);
        const schema = createGraphqlSchema(extensions);
        expect(await experimentalExecuteIncrementally({ schema, document: doc, rootValue: {} })).toEqual({
            data: { alphaItem: { id: 'a1', tag: 'alpha:a1' } },
        });
    });
});
