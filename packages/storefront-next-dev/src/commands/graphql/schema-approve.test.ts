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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Parser } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SchemaApprove from './schema-approve';
import type { SchemaException } from '../../graphql/schema-diff';

const entry = (path: string, approved = false): SchemaException => ({
    type: 'FIELD_REMOVED',
    path,
    message: `Field '${path}' was removed`,
    approved,
});

let project: string;
const exceptionsFile = () => join(project, 'sdl/schema.exceptions.json');
const store = (entries: SchemaException[]) => {
    mkdirSync(join(project, 'sdl'), { recursive: true });
    writeFileSync(exceptionsFile(), JSON.stringify(entries));
};
const stored = () => JSON.parse(readFileSync(exceptionsFile(), 'utf8')) as SchemaException[];

function createCommand(flags: Record<string, unknown> = {}) {
    const cmd = new SchemaApprove([], {} as never);
    vi.spyOn(cmd as any, 'parse').mockResolvedValue({
        flags: { 'project-directory': project, schema: 'sdl/schema.graphql', all: false, path: [], ...flags },
        args: {},
        argv: [],
        raw: [],
        metadata: {},
    });
    const log = vi.spyOn(cmd, 'log').mockImplementation(() => {});
    vi.spyOn(cmd, 'error').mockImplementation((message) => {
        throw new Error(String(message));
    });
    return { cmd, log };
}

beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'schema-approve-'));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

describe('graphql schema-approve command flags', () => {
    it('approves nothing by default and reads the exceptions beside the default contract path', async () => {
        const { flags } = await Parser.parse([], { flags: SchemaApprove.flags });
        expect(flags).toMatchObject({ all: false, path: [], schema: 'src/graphql/generated/schema.graphql' });
        expect(flags.reason).toBeUndefined();
    });

    it('collects repeated --path flags', async () => {
        const { flags } = await Parser.parse(['--path', 'Query.a', '--path', 'Query.b'], {
            flags: SchemaApprove.flags,
        });
        expect(flags.path).toEqual(['Query.a', 'Query.b']);
    });
});

describe('graphql schema-approve command', () => {
    it('approves every pending change with --all in the exceptions file beside the schema and records the reason', async () => {
        store([entry('Query.a'), entry('Query.b')]);
        const { cmd, log } = createCommand({ all: true, reason: 'clients migrated' });
        await cmd.run();
        expect(stored()).toEqual([
            { ...entry('Query.a'), approved: true, reason: 'clients migrated' },
            { ...entry('Query.b'), approved: true, reason: 'clients migrated' },
        ]);
        expect(log).toHaveBeenCalledWith('2 breaking changes approved. Run the build again to accept them.');
    });

    it('approves only the given paths and counts only the newly approved changes', async () => {
        store([entry('Query.a', true), entry('Query.b'), entry('Query.c')]);
        const { cmd, log } = createCommand({ path: ['Query.b'] });
        await cmd.run();
        expect(stored().map((pending) => [pending.path, pending.approved])).toEqual([
            ['Query.a', true],
            ['Query.b', true],
            ['Query.c', false],
        ]);
        expect(log).toHaveBeenCalledWith('1 breaking change approved. Run the build again to accept them.');
    });

    it('says nothing new was approved when everything selected is approved already', async () => {
        store([entry('Query.a', true)]);
        const { cmd, log } = createCommand({ all: true });
        await cmd.run();
        expect(log).toHaveBeenCalledWith('Nothing new to approve; the selected changes are already approved.');
    });

    it('fails and leaves the file alone when nothing is pending', async () => {
        const { cmd } = createCommand({ all: true });
        await expect(cmd.run()).rejects.toThrow(/no pending breaking changes/i);
        store([]);
        await expect(cmd.run()).rejects.toThrow(/no pending breaking changes/i);
        expect(stored()).toEqual([]);
    });

    it('fails when neither --all nor --path is given, without touching the file', async () => {
        store([entry('Query.a')]);
        const { cmd } = createCommand();
        await expect(cmd.run()).rejects.toThrow(/Select the changes to approve/);
        expect(stored()).toEqual([entry('Query.a')]);
    });

    it('reports a path that matches no pending change and leaves the file alone', async () => {
        store([entry('Query.a')]);
        const { cmd } = createCommand({ path: ['Query.a', 'Query.nope'] });
        await expect(cmd.run()).rejects.toThrow('No pending breaking change on Query.nope');
        expect(stored()).toEqual([entry('Query.a')]);
    });
});
