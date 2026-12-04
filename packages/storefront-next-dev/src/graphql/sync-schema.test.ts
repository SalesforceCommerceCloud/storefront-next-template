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
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_FILE_HEADER, syncSchemaFile } from './sync-schema';

// Stands in for a project that does not install the optional `@graphql-inspector/core`.
const inspector = vi.hoisted(() => ({ available: true, failWith: undefined as unknown }));
vi.mock('./schema-diff', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./schema-diff')>();
    return {
        ...actual,
        hasInspector: async () => inspector.available && (await actual.hasInspector()),
        reconcileSchema: async (...args: Parameters<typeof actual.reconcileSchema>) => {
            if (inspector.failWith !== undefined) throw inspector.failWith as Error;
            return actual.reconcileSchema(...args);
        },
    };
});

// The temp project resolves `graphql` like a real project does, through its own node_modules.
const GRAPHQL = "'graphql'";
const graphqlPackage = realpathSync(join(import.meta.dirname, '../../node_modules/graphql'));
const SDL = 'type Query { ping: Boolean }';

let root: string;
const put = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
};
const sync = (module = 'src/schema.ts') =>
    syncSchemaFile({ root, module: join(root, module), file: join(root, 'src/generated/schema.graphql') });

beforeEach(() => {
    inspector.available = true;
    inspector.failWith = undefined;
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-schema-')));
    mkdirSync(join(root, 'node_modules'));
    symlinkSync(graphqlPackage, join(root, 'node_modules/graphql'), 'junction');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('syncSchemaFile', () => {
    it('writes the printed schema of the default export once and reports the imported files', async () => {
        put('src/sdl.ts', `export const sdl = ${JSON.stringify(SDL)};`);
        put(
            'src/schema.ts',
            `import { buildSchema } from ${GRAPHQL};\nimport { sdl } from './sdl';\nexport default buildSchema(sdl);\n`
        );
        const first = await sync();
        expect(first.written).toBe(true);
        expect(first.dependencies).toContain(join(root, 'src/sdl.ts'));
        expect(readFileSync(join(root, 'src/generated/schema.graphql'), 'utf8')).toBe(
            `${SCHEMA_FILE_HEADER}${SDL.replace('{ ping', '{\n  ping').replace(' }', '\n}')}\n`
        );
        expect((await sync()).written).toBe(false);
    });

    it('throws for a schema that declares subscriptions and writes no SDL file', async () => {
        put(
            'src/schema.ts',
            `import { buildSchema } from ${GRAPHQL};\nexport default buildSchema('type Query { a: Int } type Subscription { tick: Int }');`
        );
        await expect(sync()).rejects.toThrow(/Subscription\.tick/);
        expect(existsSync(join(root, 'src/generated/schema.graphql'))).toBe(false);
    });

    it('writes a schema with subscriptions that it declares allowed', async () => {
        put(
            'src/schema.ts',
            `import { buildSchema, GraphQLSchema } from ${GRAPHQL};\nconst schema = buildSchema('type Query { a: Int } type Subscription { tick: Int }');\nexport default new GraphQLSchema({ ...schema.toConfig(), extensions: { 'sfnext.subscriptions': true } });`
        );
        expect((await sync()).written).toBe(true);
    });

    it('rewrites the file when the schema changes', async () => {
        put(
            'src/schema.ts',
            `import { buildSchema } from ${GRAPHQL};\nexport default buildSchema('type Query { a: Int }');`
        );
        await sync();
        put(
            'src/schema.ts',
            `import { buildSchema } from ${GRAPHQL};\nexport default buildSchema('type Query { a: Int b: Int }');`
        );
        expect((await sync()).written).toBe(true);
        expect(readFileSync(join(root, 'src/generated/schema.graphql'), 'utf8')).toContain('b: Int');
    });

    it('accepts a function, also an async one, that returns the schema', async () => {
        put(
            'src/schema.ts',
            `import { buildSchema } from ${GRAPHQL};\nexport default async () => buildSchema(${JSON.stringify(SDL)});`
        );
        expect((await sync()).written).toBe(true);
    });

    it('rejects a module without a schema export and writes nothing', async () => {
        put('src/schema.ts', 'export default 42;');
        await expect(sync()).rejects.toThrow(/must default-export a GraphQLSchema/);
        expect(existsSync(join(root, 'src/generated/schema.graphql'))).toBe(false);
    });

    it('rejects a module that cannot be loaded', async () => {
        await expect(sync('src/missing.ts')).rejects.toThrow();
    });
});

describe('syncSchemaFile schema contract', () => {
    const contract = () => join(root, 'src/generated/schema.graphql');
    const draft = () => join(root, 'src/generated/schema.draft.graphql');
    const exceptions = () => join(root, 'src/generated/schema.exceptions.json');
    const schemaOf = (sdl: string) =>
        put(
            'src/schema.ts',
            `import { buildSchema } from ${GRAPHQL};\nexport default buildSchema(${JSON.stringify(sdl)});`
        );

    /** What an earlier blocked run left behind. */
    const leftovers = () => {
        put('src/generated/schema.draft.graphql', 'type Query { stale: Int }');
        put(
            'src/generated/schema.exceptions.json',
            JSON.stringify([{ type: 'FIELD_REMOVED', path: 'Query.old', message: 'old', approved: true }])
        );
    };

    it('keeps the contract on a breaking change, writes the draft and an unapproved stub, and reports it', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        const before = readFileSync(contract(), 'utf8');
        schemaOf('type Query { a: Int }');
        const result = await sync();
        expect(result.written).toBe(false);
        expect(result.blocked.map((change) => change.type)).toEqual(['FIELD_REMOVED']);
        expect(readFileSync(contract(), 'utf8')).toBe(before);
        expect(readFileSync(draft(), 'utf8')).toContain('type Query');
        expect(readFileSync(draft(), 'utf8')).not.toContain('b: Int');
        expect(JSON.parse(readFileSync(exceptions(), 'utf8'))).toEqual([
            expect.objectContaining({ type: 'FIELD_REMOVED', path: 'Query.b', approved: false }),
        ]);
    });

    it('stays blocked while the stub is unapproved', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        await sync();
        expect((await sync()).blocked).toHaveLength(1);
    });

    it('leaves the draft and the exceptions untouched while the blocked schema stays the same, so a watcher sees no change', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        await sync();
        const past = new Date(Date.now() - 60_000);
        for (const file of [draft(), exceptions()]) utimesSync(file, past, past);
        await sync();
        for (const file of [draft(), exceptions()])
            expect(statSync(file).mtimeMs, file).toBeCloseTo(past.getTime(), -1);
    });

    it('rewrites the draft when the blocked schema changes', async () => {
        schemaOf('type Query { a: Int b: Int c: Int }');
        await sync();
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        await sync();
        expect(readFileSync(draft(), 'utf8')).not.toContain('b: Int');
    });

    it('reports only the breaking changes as blocked and keeps a stub for each of them alone', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int c: Int d: Int }');
        const result = await sync();
        expect(result.blocked.map((change) => [change.level, change.path])).toEqual([['BREAKING', 'Query.b']]);
        expect(JSON.parse(readFileSync(exceptions(), 'utf8'))).toEqual([
            expect.objectContaining({ type: 'FIELD_REMOVED', path: 'Query.b', approved: false }),
        ]);
    });

    it('does not mistake a contract with Windows line endings for a change', async () => {
        schemaOf('type Query { a: Int }');
        await sync();
        writeFileSync(contract(), readFileSync(contract(), 'utf8').replace(/\n/g, '\r\n'));
        expect(await sync()).toMatchObject({ written: false, blocked: [] });
        expect(readFileSync(contract(), 'utf8')).toContain('\r\n');
    });

    it('names the contract file when it is not valid GraphQL, and leaves it as it is', async () => {
        schemaOf('type Query { a: Int }');
        mkdirSync(join(root, 'src/generated'), { recursive: true });
        const conflicted = '<<<<<<< HEAD\ntype Query { a: Int }\n=======\ntype Query { b: Int }\n>>>>>>> main\n';
        writeFileSync(contract(), conflicted);
        await expect(sync()).rejects.toThrow(
            new RegExp(`${contract().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .*merge conflict`, 's')
        );
        expect(readFileSync(contract(), 'utf8')).toBe(conflicted);
    });

    it('names the contract file when it parses but is not a valid schema, and leaves it as it is', async () => {
        schemaOf('type Query { a: Int }');
        mkdirSync(join(root, 'src/generated'), { recursive: true });
        const duplicated = 'type Query { a: Int }\ntype Product { a: Int }\ntype Product { b: Int }\n';
        writeFileSync(contract(), duplicated);
        await expect(sync()).rejects.toThrow(
            new RegExp(
                `${contract().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .*There can be only one type named "Product"`,
                's'
            )
        );
        expect(readFileSync(contract(), 'utf8')).toBe(duplicated);
    });

    it('does not blame the contract file for a failure that is not a syntax error', async () => {
        schemaOf('type Query { a: Int }');
        await sync();
        schemaOf('type Query { a: Int b: Int }');
        inspector.failWith = new Error('inspector exploded');
        await expect(sync()).rejects.toThrow(/^inspector exploded$/);
    });

    it('names the exceptions file, not the contract, when the exceptions are not valid', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        writeFileSync(exceptions(), '{ nope');
        await expect(sync()).rejects.toThrow(`${exceptions()}: not valid JSON`);
    });

    it('accepts the schema once the stub is approved, then removes the draft and the exceptions', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        await sync();
        const stubs = JSON.parse(readFileSync(exceptions(), 'utf8')) as { approved: boolean }[];
        writeFileSync(exceptions(), JSON.stringify(stubs.map((stub) => ({ ...stub, approved: true }))));
        const result = await sync();
        expect(result).toMatchObject({ written: true, blocked: [] });
        expect(result.accepted.map((change) => change.type)).toEqual(['FIELD_REMOVED']);
        expect(readFileSync(contract(), 'utf8')).not.toContain('b: Int');
        expect(existsSync(draft())).toBe(false);
        expect(existsSync(exceptions())).toBe(false);
    });

    it('accepts non-breaking changes without an exception', async () => {
        schemaOf('type Query { a: Int }');
        await sync();
        schemaOf('type Query { a: Int b: Int }');
        leftovers();
        expect(await sync()).toMatchObject({ written: true, blocked: [], accepted: [] });
        expect(existsSync(draft())).toBe(false);
        expect(existsSync(exceptions())).toBe(false);
    });

    it('accepts the removal of a deprecated field without an exception and reports no accepted breaking change', async () => {
        schemaOf('type Query { a: Int old: Int @deprecated }');
        await sync();
        schemaOf('type Query { a: Int }');
        expect(await sync()).toMatchObject({ written: true, blocked: [], accepted: [] });
        expect(readFileSync(contract(), 'utf8')).not.toContain('old');
    });

    it('removes leftovers when the schema equals the contract again', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        await sync();
        schemaOf('type Query { a: Int b: Int }');
        expect(await sync()).toMatchObject({ written: false, blocked: [] });
        expect(existsSync(draft())).toBe(false);
        expect(existsSync(exceptions())).toBe(false);
    });

    it('writes the schema without a gate when the inspector is not installed', async () => {
        schemaOf('type Query { a: Int b: Int }');
        await sync();
        schemaOf('type Query { a: Int }');
        inspector.available = false;
        leftovers();
        expect(await sync()).toMatchObject({ written: true, blocked: [], accepted: [] });
        expect(readFileSync(contract(), 'utf8')).not.toContain('b: Int');
        expect(existsSync(draft())).toBe(false);
        expect(existsSync(exceptions())).toBe(false);
    });

    describe('with check', () => {
        const check = () =>
            syncSchemaFile({
                root,
                module: join(root, 'src/schema.ts'),
                file: contract(),
                check: true,
            });

        it('reports a missing contract as to be written and creates nothing', async () => {
            schemaOf('type Query { a: Int }');
            expect((await check()).written).toBe(true);
            expect(existsSync(contract())).toBe(false);
        });

        it('reports an up-to-date contract and leaves the leftovers of an earlier decision alone', async () => {
            schemaOf('type Query { a: Int }');
            await sync();
            leftovers();
            expect((await check()).written).toBe(false);
            expect(existsSync(draft())).toBe(true);
            expect(existsSync(exceptions())).toBe(true);
        });

        it('reports a changed schema, breaking or not, without writing the contract, the draft or the exceptions', async () => {
            schemaOf('type Query { a: Int b: Int }');
            await sync();
            const before = readFileSync(contract(), 'utf8');
            schemaOf('type Query { a: Int }');
            expect((await check()).written).toBe(true);
            expect(readFileSync(contract(), 'utf8')).toBe(before);
            expect(existsSync(draft())).toBe(false);
            expect(existsSync(exceptions())).toBe(false);
        });
    });
});
