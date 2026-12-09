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
import VercelPush from './push';
import { runVercelCli } from '../../runtimes/vercel/cli';
import { stageMonorepoDeploy } from '../../runtimes/vercel/stage';

vi.mock('../../runtimes/vercel/cli', () => ({ runVercelCli: vi.fn() }));
vi.mock('../../runtimes/vercel/stage', () => ({ stageMonorepoDeploy: vi.fn() }));

function createCommand(flags: Record<string, unknown>) {
    const cmd = new VercelPush([], {} as never);
    vi.spyOn(cmd as any, 'parse').mockResolvedValue({
        flags: { 'project-directory': '/proj', prod: false, 'skip-domain': false, 'skip-build': false, ...flags },
        args: {},
        argv: [],
        raw: [],
        metadata: {},
    });
    vi.spyOn(cmd, 'error').mockImplementation(((message: string) => {
        throw new Error(message);
    }) as never);
    return cmd;
}

describe('vercel push command', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('keeps `vercel:deploy` as an alias', () => {
        expect(VercelPush.aliases).toEqual(['vercel:deploy']);
    });

    it('builds, then deploys the prebuilt output', async () => {
        await createCommand({}).run();

        expect(runVercelCli).toHaveBeenNthCalledWith(1, '/proj', ['build']);
        expect(runVercelCli).toHaveBeenNthCalledWith(2, '/proj', ['deploy', '--prebuilt'], { cwd: undefined });
    });

    it('passes --prod to both steps', async () => {
        await createCommand({ prod: true }).run();

        expect(runVercelCli).toHaveBeenNthCalledWith(1, '/proj', ['build', '--prod']);
        expect(runVercelCli).toHaveBeenNthCalledWith(2, '/proj', ['deploy', '--prebuilt', '--prod'], {
            cwd: undefined,
        });
    });

    it('passes --skip-domain to the deploy only', async () => {
        await createCommand({ prod: true, 'skip-domain': true }).run();

        expect(runVercelCli).toHaveBeenNthCalledWith(1, '/proj', ['build', '--prod']);
        expect(runVercelCli).toHaveBeenNthCalledWith(2, '/proj', ['deploy', '--prebuilt', '--prod', '--skip-domain'], {
            cwd: undefined,
        });
    });

    it('deploys from the staged copy in a monorepo checkout and cleans it up', async () => {
        const cleanup = vi.fn();
        vi.mocked(stageMonorepoDeploy).mockReturnValueOnce({ directory: '/tmp/staged', cleanup });

        await createCommand({}).run();

        expect(runVercelCli).toHaveBeenLastCalledWith('/proj', ['deploy', '--prebuilt'], { cwd: '/tmp/staged' });
        expect(cleanup).toHaveBeenCalled();
    });

    it('skips the build with --skip-build', async () => {
        await createCommand({ 'skip-build': true }).run();

        expect(runVercelCli).toHaveBeenCalledTimes(1);
        expect(runVercelCli).toHaveBeenCalledWith('/proj', ['deploy', '--prebuilt'], { cwd: undefined });
    });

    it('reports failures through this.error', async () => {
        vi.mocked(runVercelCli).mockImplementation(() => {
            throw new Error('boom');
        });
        await expect(createCommand({}).run()).rejects.toThrow('boom');
    });
});
