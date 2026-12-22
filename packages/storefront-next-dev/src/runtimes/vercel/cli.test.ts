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
import { spawnSync } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runVercelCli, vercelBuildEnv } from './cli';
import { assertVercelInitialized } from './init';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
vi.mock('./init', () => ({ assertVercelInitialized: vi.fn() }));

describe('vercel cli', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('selects Vercel explicitly and via the platform variable', () => {
        expect(vercelBuildEnv({ FOO: 'bar' })).toEqual({ FOO: 'bar', RUNTIME_TARGET: 'vercel', VERCEL: '1' });
    });

    it('runs vercel in the project directory with the Vercel runtime env', () => {
        vi.mocked(spawnSync).mockReturnValue({ status: 0 } as never);

        runVercelCli('/proj', ['build', '--prod']);

        expect(spawnSync).toHaveBeenCalledWith(
            'vercel',
            ['build', '--prod'],
            expect.objectContaining({
                cwd: '/proj',
                env: expect.objectContaining({ RUNTIME_TARGET: 'vercel', VERCEL: '1' }),
            })
        );
    });

    it('fails before spawning when the project is not initialized', () => {
        vi.mocked(assertVercelInitialized).mockImplementationOnce(() => {
            throw new Error('run sfnext vercel init');
        });

        expect(() => runVercelCli('/proj', ['build'])).toThrow(/sfnext vercel init/);
        expect(assertVercelInitialized).toHaveBeenCalledWith('/proj');
        expect(spawnSync).not.toHaveBeenCalled();
    });

    it('throws an install hint when vercel cannot be spawned', () => {
        vi.mocked(spawnSync).mockReturnValue({ error: new Error('ENOENT') } as never);
        expect(() => runVercelCli('/proj', ['build'])).toThrow(/npm i -g vercel/);
    });

    it('throws on a non-zero exit code', () => {
        vi.mocked(spawnSync).mockReturnValue({ status: 2 } as never);
        expect(() => runVercelCli('/proj', ['deploy'])).toThrow(/exited with code 2/);
    });
});
