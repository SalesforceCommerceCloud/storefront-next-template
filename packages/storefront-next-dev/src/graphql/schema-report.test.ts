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
import { execFileSync } from 'node:child_process';
import { sep } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compareSchemas, readBaseSchema } from './schema-report';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

const BASE = 'type Query { a: Int old: Int @deprecated }';
const HEAD_BREAKING = 'type Query { a: Int }';
const HEAD_SAFE = 'type Query { a: Int old: Int @deprecated b: Int }';

describe('compareSchemas', () => {
    it('reports no changes for equal schemas and passes', async () => {
        const result = await compareSchemas({ baseSdl: BASE, headSdl: BASE, failOn: 'breaking', format: 'text' });
        expect(result).toMatchObject({ failed: false, changes: [], output: 'No schema changes.' });
    });

    it('fails on a breaking change by default level and lists it first in text', async () => {
        const result = await compareSchemas({
            baseSdl: 'type Query { a: Int b: Int }',
            headSdl: 'type Query { b: Int c: Int }',
            failOn: 'breaking',
            format: 'text',
        });
        expect(result.failed).toBe(true);
        expect(result.output.split('\n')[0]).toMatch(/^BREAKING +Field 'a' was removed/);
        expect(result.output).toMatch(/NON_BREAKING +Field 'c' was added/);
    });

    it('lists the changes by level, however the inspector orders them', async () => {
        const result = await compareSchemas({
            baseSdl: 'type Query { a: Int } type B { b: Int }',
            headSdl: 'type Query { a: Int c: Int } type B { z: Int }',
            failOn: 'none',
            format: 'text',
        });
        expect(result.changes.map((change) => change.level)).toEqual(['BREAKING', 'NON_BREAKING', 'NON_BREAKING']);
    });

    it('treats the removal of an already deprecated field as dangerous, not breaking', async () => {
        const removed = await compareSchemas({
            baseSdl: BASE,
            headSdl: HEAD_BREAKING,
            failOn: 'breaking',
            format: 'text',
        });
        expect(removed.failed).toBe(false);
        expect(removed.changes.map((change) => change.level)).toEqual(['DANGEROUS']);
        const strict = await compareSchemas({
            baseSdl: BASE,
            headSdl: HEAD_BREAKING,
            failOn: 'dangerous',
            format: 'text',
        });
        expect(strict.failed).toBe(true);
    });

    it('never fails with none', async () => {
        const result = await compareSchemas({
            baseSdl: 'type Query { a: Int }',
            headSdl: 'type Query { b: Int }',
            failOn: 'none',
            format: 'text',
        });
        expect(result.failed).toBe(false);
        expect(result.changes.some((change) => change.level === 'BREAKING')).toBe(true);
    });

    it('fails on a dangerous change at the dangerous level and on a breaking one as well', async () => {
        const dangerous = await compareSchemas({
            baseSdl: BASE,
            headSdl: HEAD_BREAKING,
            failOn: 'dangerous',
            format: 'text',
        });
        expect(dangerous.failed).toBe(true);
        const breaking = await compareSchemas({
            baseSdl: 'type Query { a: Int b: Int }',
            headSdl: 'type Query { a: Int }',
            failOn: 'dangerous',
            format: 'text',
        });
        expect(breaking.failed).toBe(true);
    });

    it('does not fail on a dangerous change with none', async () => {
        const result = await compareSchemas({ baseSdl: BASE, headSdl: HEAD_BREAKING, failOn: 'none', format: 'text' });
        expect(result).toMatchObject({ failed: false });
        expect(result.changes).toHaveLength(1);
    });

    it('does not fail on non-breaking changes at the dangerous level', async () => {
        const result = await compareSchemas({ baseSdl: BASE, headSdl: HEAD_SAFE, failOn: 'dangerous', format: 'text' });
        expect(result.failed).toBe(false);
    });

    it('renders markdown with the verdict and one bullet per change', async () => {
        const result = await compareSchemas({
            baseSdl: 'type Query { a: Int }',
            headSdl: 'type Query { b: Int }',
            failOn: 'breaking',
            format: 'markdown',
        });
        expect(result.output).toContain('### GraphQL schema changes');
        expect(result.output).toMatch(/- \*\*BREAKING\*\* `Query.a`: Field 'a' was removed/);
        expect(result.output).toContain('Breaking changes: 1 · Dangerous: 0 · Non-breaking: 1');
    });

    it('counts every level in the markdown summary', async () => {
        const result = await compareSchemas({
            baseSdl: 'type Query { a: Int old: Int @deprecated gone: Int }',
            headSdl: 'type Query { a: Int b: Int }',
            failOn: 'none',
            format: 'markdown',
        });
        expect(result.output).toContain('Breaking changes: 1 · Dangerous: 1 · Non-breaking: 1');
    });

    it('renders markdown without a path for a change that has none', async () => {
        const result = await compareSchemas({
            baseSdl: 'schema { query: Query } type Query { a: Int } type Other { a: Int }',
            headSdl: 'schema { query: Other } type Query { a: Int } type Other { a: Int }',
            failOn: 'none',
            format: 'markdown',
        });
        expect(result.output).toMatch(/- \*\*BREAKING\*\* /);
        expect(result.output).not.toContain('``');
    });

    it('renders markdown for no changes', async () => {
        const result = await compareSchemas({ baseSdl: BASE, headSdl: BASE, failOn: 'breaking', format: 'markdown' });
        expect(result.output).toContain('No schema changes.');
    });

    it('renders json with the changes and the verdict', async () => {
        const result = await compareSchemas({
            baseSdl: 'type Query { a: Int }',
            headSdl: 'type Query { b: Int }',
            failOn: 'breaking',
            format: 'json',
        });
        expect(JSON.parse(result.output)).toMatchObject({
            failed: true,
            failOn: 'breaking',
            changes: expect.arrayContaining([expect.objectContaining({ type: 'FIELD_REMOVED', level: 'BREAKING' })]),
        });
        expect(JSON.parse(result.output).changes).toEqual(result.changes);
    });
});

describe('readBaseSchema', () => {
    const read = () => readBaseSchema({ ref: 'origin/main', file: 'src/s.graphql', cwd: '/p' });
    const gitFails = (stderr: string) => Object.assign(new Error('Command failed'), { stderr });

    /** Answers the three git calls in the order the function makes them. */
    function git(answers: { commit?: () => string; tree?: () => string; show?: () => string }) {
        vi.mocked(execFileSync).mockImplementation(((_file: string, args: string[]) => {
            if (args[0] === 'rev-parse') return (answers.commit ?? (() => 'abc123\n'))();
            if (args[0] === 'ls-tree') return (answers.tree ?? (() => '100644 blob abc123\tsrc/s.graphql\n'))();
            return (answers.show ?? (() => 'type Query { a: Int }\r\n'))();
        }) as typeof execFileSync);
    }

    beforeEach(() => {
        vi.mocked(execFileSync).mockReset();
    });

    it('returns the file content at the ref, read relative to the project directory, with LF line endings', () => {
        git({});
        expect(read()).toBe('type Query { a: Int }\n');
        const calls = vi.mocked(execFileSync).mock.calls;
        expect(calls.map(([file, args]) => [file, ...(args as string[])])).toEqual([
            ['git', 'rev-parse', '--verify', 'origin/main^{commit}'],
            ['git', 'ls-tree', 'origin/main', '--', './src/s.graphql'],
            ['git', 'show', 'origin/main:./src/s.graphql'],
        ]);
        for (const [, , options] of calls) expect(options).toMatchObject({ cwd: '/p', encoding: 'utf8' });
        expect(calls[2][2]).toMatchObject({ maxBuffer: 64 * 1024 * 1024 });
    });

    it('addresses the file with forward slashes however the platform separates the path', () => {
        git({});
        readBaseSchema({ ref: 'origin/main', file: ['src', 'sdl', 's.graphql'].join(sep), cwd: '/p' });
        const args = vi.mocked(execFileSync).mock.calls.map(([, a]) => a as string[]);
        expect(args[1]).toEqual(['ls-tree', 'origin/main', '--', './src/sdl/s.graphql']);
        expect(args[2]).toEqual(['show', 'origin/main:./src/sdl/s.graphql']);
    });

    it('returns undefined, without reading it, when the ref has no such file', () => {
        git({ tree: () => '' });
        expect(read()).toBeUndefined();
        expect(vi.mocked(execFileSync).mock.calls.some(([, args]) => (args as string[])[0] === 'show')).toBe(false);
    });

    it('fails when the path is a directory at the ref, instead of reading it as a schema', () => {
        git({ tree: () => '040000 tree abc123\tsrc/s.graphql\n' });
        expect(read).toThrow('origin/main:src/s.graphql is not a file');
        expect(vi.mocked(execFileSync).mock.calls.some(([, args]) => (args as string[])[0] === 'show')).toBe(false);
    });

    it('fails when the ref is not available, with what git said and how to fetch it', () => {
        git({
            commit: () => {
                throw gitFails('fatal: Needed a single revision\nmore');
            },
        });
        expect(read).toThrow(
            'Base ref "origin/main" is not available (fatal: Needed a single revision). Fetch it first, for example: git fetch --depth=1 origin <branch>'
        );
        expect(vi.mocked(execFileSync)).toHaveBeenCalledTimes(1);
    });

    it('fails with the error message when git has no output on stderr', () => {
        git({
            commit: () => {
                throw new Error('spawn git ENOENT');
            },
        });
        expect(read).toThrow('(spawn git ENOENT)');
    });

    it('fails with the thrown value when git throws something that is not an error', () => {
        git({
            commit: () => {
                throw 'git is gone' as unknown as Error;
            },
        });
        expect(read).toThrow('(git is gone)');
    });

    it('fails when the file cannot be read although the ref has it, instead of treating it as absent', () => {
        git({
            show: () => {
                throw new Error('spawnSync git ENOBUFS');
            },
        });
        expect(read).toThrow('Cannot read origin/main:src/s.graphql: spawnSync git ENOBUFS');
    });

    it('rejects a ref that git would read as an option, without running git', () => {
        expect(() => readBaseSchema({ ref: '--output=x', file: 'src/s.graphql', cwd: '/p' })).toThrow(
            'Invalid base ref "--output=x"'
        );
        expect(execFileSync).not.toHaveBeenCalled();
    });
});
