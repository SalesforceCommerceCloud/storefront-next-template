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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Generate from './generate';
import { loadGraphqlOperationsApi } from '../../graphql/load-api';

vi.mock('../../graphql/load-api', () => ({ loadGraphqlOperationsApi: vi.fn() }));

const api = { generate: vi.fn(), check: vi.fn() };

function createCommand(flags: Record<string, unknown> = {}) {
    const cmd = new Generate([], {} as never);
    vi.spyOn(cmd as any, 'parse').mockResolvedValue({
        flags: { 'project-directory': '/p', check: false, ...flags },
        args: {},
        argv: [],
        raw: [],
        metadata: {},
    });
    const log = vi.spyOn(cmd, 'log').mockImplementation(() => {});
    const error = vi.spyOn(cmd, 'error').mockImplementation((message) => {
        throw new Error(String(message));
    });
    return { cmd, log, error };
}

const result = (overrides = {}) => ({
    operations: ['A', 'B'],
    skipped: [],
    inlineFiles: [],
    written: [],
    removed: [],
    ...overrides,
});

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(loadGraphqlOperationsApi).mockResolvedValue(api);
});

describe('graphql generate', () => {
    describe('without a GraphQL plugin', () => {
        beforeEach(() => {
            vi.mocked(loadGraphqlOperationsApi).mockResolvedValue(undefined);
        });

        it('fails by default', async () => {
            const { cmd } = createCommand();
            await expect(cmd.run()).rejects.toThrow(/No generating GraphQL operations plugin/);
        });

        it.each([
            false,
            true,
        ])('with --if-present it reports nothing to generate and succeeds (check: %s)', async (check) => {
            const { cmd, log, error } = createCommand({ 'if-present': true, check });
            await cmd.run();
            expect(error).not.toHaveBeenCalled();
            expect(log).toHaveBeenCalledWith(expect.stringMatching(/nothing to generate/i));
        });
    });

    it('loads the api of the project directory', async () => {
        api.generate.mockResolvedValue({ result: result() });
        await createCommand().cmd.run();
        expect(loadGraphqlOperationsApi).toHaveBeenCalledWith('/p');
    });

    it('lists the written and removed files', async () => {
        api.generate.mockResolvedValue({
            result: result({ written: ['src/a.ts', 'src/b.ts'], removed: ['src/old.ts'] }),
        });
        const { cmd, log } = createCommand();
        await cmd.run();
        const output = log.mock.calls.map(([line]) => line).join('\n');
        expect(output).toContain('2 operations');
        expect(output).toContain('written src/a.ts');
        expect(output).toContain('written src/b.ts');
        expect(output).toContain('removed src/old.ts');
    });

    it('says the files are up to date when nothing changed', async () => {
        api.generate.mockResolvedValue({ result: result() });
        const { cmd, log } = createCommand();
        await cmd.run();
        expect(log).toHaveBeenCalledWith(expect.stringMatching(/up to date/));
    });

    it('fails with the reason when a breaking schema change is not approved', async () => {
        api.generate.mockResolvedValue({ result: result(), blocked: 'The schema module has breaking changes' });
        await expect(createCommand().cmd.run()).rejects.toThrow('The schema module has breaking changes');
    });

    it('fails when the project has no graphql operations plugin', async () => {
        vi.mocked(loadGraphqlOperationsApi).mockResolvedValue(undefined);
        await expect(createCommand().cmd.run()).rejects.toThrow(/no generating GraphQL operations plugin/i);
    });

    it('points a project that generates with GraphQL Code Generator to that tool', async () => {
        vi.mocked(loadGraphqlOperationsApi).mockResolvedValue(undefined);
        await expect(createCommand().cmd.run()).rejects.toThrow(/generate: false.*graphql-codegen/s);
    });

    it('with --check reports an up-to-date project and generates nothing', async () => {
        api.check.mockResolvedValue({ written: [], removed: [] });
        const { cmd, log } = createCommand({ check: true });
        await cmd.run();
        expect(api.generate).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringMatching(/up to date/));
    });

    it.each([
        ['only changed files', { written: ['src/a.ts'], removed: [] }, /changed or missing: src\/a\.ts/],
        ['only obsolete files', { written: [], removed: ['src/old.ts'] }, /obsolete: src\/old\.ts/],
    ])('with --check fails when there are %s', async (_name, pending, message) => {
        api.check.mockResolvedValue(pending);
        const { cmd, log } = createCommand({ check: true });
        await expect(cmd.run()).rejects.toThrow(message);
        expect(log).not.toHaveBeenCalledWith(expect.stringMatching(/up to date/));
    });

    it.each([
        ['only written files', result({ written: ['src/a.ts'] }), 'written src/a.ts'],
        ['only removed files', result({ removed: ['src/old.ts'] }), 'removed src/old.ts'],
    ])('lists %s and does not call the project up to date', async (_name, generated, line) => {
        api.generate.mockResolvedValue({ result: generated });
        const { cmd, log } = createCommand();
        await cmd.run();
        expect(log).toHaveBeenCalledWith(`  ${line}`);
        expect(log).not.toHaveBeenCalledWith(expect.stringMatching(/up to date/));
    });

    it('with --check fails and names the outdated files and the command that fixes them', async () => {
        api.check.mockResolvedValue({ written: ['src/a.ts'], removed: ['src/old.ts'] });
        const { cmd } = createCommand({ check: true });
        await expect(cmd.run()).rejects.toThrow(
            /out of date[\s\S]*src\/a\.ts[\s\S]*src\/old\.ts[\s\S]*graphql generate/
        );
        expect(api.generate).not.toHaveBeenCalled();
    });
});
