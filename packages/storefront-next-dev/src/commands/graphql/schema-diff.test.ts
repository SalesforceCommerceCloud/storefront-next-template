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
import { Parser } from '@oclif/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { join } from 'node:path';
import SchemaDiff from './schema-diff';
import { compareSchemas, readBaseSchema } from '../../graphql/schema-report';
import { hasInspector } from '../../graphql/schema-diff';

vi.mock('node:fs', () => ({ default: { existsSync: vi.fn(), readFileSync: vi.fn() } }));
vi.mock('../../graphql/schema-diff', () => ({ hasInspector: vi.fn() }));
vi.mock('../../graphql/schema-report', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../graphql/schema-report')>()),
    compareSchemas: vi.fn(),
    readBaseSchema: vi.fn(),
}));

function createCommand(flags: Record<string, unknown> = {}) {
    const cmd = new SchemaDiff([], {} as never);
    vi.spyOn(cmd as any, 'parse').mockResolvedValue({
        flags: {
            'project-directory': '/p',
            base: 'origin/main',
            schema: 'src/graphql/generated/schema.graphql',
            'fail-on': 'breaking',
            format: 'text',
            ...flags,
        },
        args: {},
        argv: [],
        raw: [],
        metadata: {},
    });
    const log = vi.spyOn(cmd, 'log').mockImplementation(() => {});
    const exit = vi.spyOn(cmd, 'exit').mockImplementation((code?: number) => {
        throw new Error(`exit ${code}`);
    });
    const error = vi.spyOn(cmd, 'error').mockImplementation((message) => {
        throw new Error(String(message));
    });
    return { cmd, log, exit, error };
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(hasInspector).mockResolvedValue(true);
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('head sdl');
    vi.mocked(readBaseSchema).mockReturnValue('base sdl');
    vi.mocked(compareSchemas).mockResolvedValue({ changes: [], failed: false, output: 'report' });
});

describe('graphql schema-diff command flags', () => {
    const parse = (...argv: string[]) => Parser.parse(argv, { flags: SchemaDiff.flags });

    it('fails on breaking changes, prints text and reads the contract at the default path unless told otherwise', async () => {
        const { flags } = await parse('--base', 'origin/main');
        expect(flags).toMatchObject({
            'fail-on': 'breaking',
            format: 'text',
            schema: 'src/graphql/generated/schema.graphql',
        });
    });

    it('accepts every fail-on level and format and rejects others', async () => {
        for (const level of ['breaking', 'dangerous', 'none'])
            expect((await parse('--base', 'b', '--fail-on', level)).flags['fail-on']).toBe(level);
        for (const format of ['text', 'markdown', 'json'])
            expect((await parse('--base', 'b', '--format', format)).flags.format).toBe(format);
        await expect(parse('--base', 'b', '--fail-on', 'critical')).rejects.toThrow(/Expected --fail-on=critical/);
        await expect(parse('--base', 'b', '--format', 'xml')).rejects.toThrow(/Expected --format=xml/);
    });

    it('requires a base ref', async () => {
        await expect(parse()).rejects.toThrow(/Missing required flag base/);
    });
});

describe('graphql schema-diff command', () => {
    it('compares the schema at the base ref with the working tree and prints the report', async () => {
        const { cmd, log } = createCommand();
        await cmd.run();
        expect(readBaseSchema).toHaveBeenCalledWith({
            ref: 'origin/main',
            file: 'src/graphql/generated/schema.graphql',
            cwd: '/p',
        });
        expect(compareSchemas).toHaveBeenCalledWith({
            baseSdl: 'base sdl',
            headSdl: 'head sdl',
            failOn: 'breaking',
            format: 'text',
        });
        expect(log).toHaveBeenCalledWith('report');
    });

    it('reads the schema file and the base schema relative to the project directory', async () => {
        const { cmd } = createCommand({ 'project-directory': '/proj', schema: 'sdl/s.graphql' });
        await cmd.run();
        const file = join('/proj', 'sdl/s.graphql');
        expect(fs.existsSync).toHaveBeenCalledWith(file);
        expect(fs.readFileSync).toHaveBeenCalledWith(file, 'utf8');
        expect(readBaseSchema).toHaveBeenCalledWith({ ref: 'origin/main', file: 'sdl/s.graphql', cwd: '/proj' });
    });

    it.each([
        ['none', 'markdown'],
        ['dangerous', 'json'],
    ])('passes --fail-on %s and --format %s on to the comparison', async (failOn, format) => {
        const { cmd } = createCommand({ 'fail-on': failOn, format });
        await cmd.run();
        expect(compareSchemas).toHaveBeenCalledWith({ baseSdl: 'base sdl', headSdl: 'head sdl', failOn, format });
    });

    it('exits with 1 when a change reaches the fail level', async () => {
        vi.mocked(compareSchemas).mockResolvedValue({ changes: [], failed: true, output: 'report' });
        const { cmd, log } = createCommand();
        await expect(cmd.run()).rejects.toThrow('exit 1');
        expect(log).toHaveBeenCalledWith('report');
    });

    it('skips with a hint when the base ref has no schema file', async () => {
        vi.mocked(readBaseSchema).mockReturnValue(undefined);
        const { cmd, log } = createCommand();
        await cmd.run();
        expect(compareSchemas).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('origin/main:src/graphql/generated/schema.graphql'));
    });

    it('fails, and compares nothing, when the base ref cannot be read', async () => {
        vi.mocked(readBaseSchema).mockImplementation(() => {
            throw new Error('Base ref "origin/main" is not available (fatal: Needed a single revision).');
        });
        const { cmd, log } = createCommand();
        await expect(cmd.run()).rejects.toThrow('Base ref "origin/main" is not available');
        expect(compareSchemas).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
    });

    it('fails when the schema file does not exist in the project', async () => {
        vi.mocked(fs.existsSync).mockReturnValue(false);
        const { cmd } = createCommand();
        await expect(cmd.run()).rejects.toThrow(/schema file not found/i);
    });

    it('fails with an install hint when the inspector is not installed', async () => {
        vi.mocked(hasInspector).mockResolvedValue(false);
        const { cmd } = createCommand();
        await expect(cmd.run()).rejects.toThrow(/@graphql-inspector\/core/);
    });
});
