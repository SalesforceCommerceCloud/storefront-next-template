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
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { isUninstallScript, runUninstallScript } from './run-uninstall-script';

describe('isUninstallScript', () => {
    it.each(['instructions/a.mjs', 'instructions/a.js'])('runs %s', (file) => {
        expect(isUninstallScript(file)).toBe(true);
    });

    it.each([
        'instructions/a.mdc',
        'instructions/a.mjs.md',
        'instructions/a.json',
        undefined,
    ])('leaves %s to an agent', (file) => {
        expect(isUninstallScript(file)).toBe(false);
    });
});

describe('runUninstallScript', () => {
    let base: string;
    let project: string;

    const writeScript = (name: string, source: string) => {
        const file = path.join(project, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, source);
        return file;
    };

    beforeEach(() => {
        base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-uninstall-')));
        project = path.join(base, 'project');
        fs.mkdirSync(project);
    });

    afterEach(() => {
        fs.rmSync(base, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    it('calls the default export with the project and strict, and returns what it edited', async () => {
        writeScript(
            'instructions/ok.mjs',
            `export default ({ projectDirectory, strict }) => ({ modified: [projectDirectory + '|' + strict], warnings: [] });`
        );

        await expect(runUninstallScript(project, 'instructions/ok.mjs', true)).resolves.toEqual([`${project}|true`]);
        await expect(runUninstallScript(project, 'instructions/ok.mjs', false)).resolves.toEqual([`${project}|false`]);
    });

    it('reports edited files below the project directory as given when it is a symlink', async () => {
        const link = path.join(base, 'link');
        fs.symlinkSync(project, link);
        writeScript(
            'instructions/real.mjs',
            `export default () => ({ modified: [${JSON.stringify(path.join(project, 'package.json'))}, '/elsewhere/x.json'], warnings: [] });`
        );

        await expect(runUninstallScript(link, 'instructions/real.mjs', false)).resolves.toEqual([
            path.join(link, 'package.json'),
            '/elsewhere/x.json',
        ]);
    });

    it('treats a file name that starts with two dots as inside the project', async () => {
        const link = path.join(base, 'link');
        fs.symlinkSync(project, link);
        writeScript(
            'instructions/dots.mjs',
            `export default () => ({ modified: [${JSON.stringify(path.join(project, '..foo.json'))}], warnings: [] });`
        );

        await expect(runUninstallScript(link, 'instructions/dots.mjs', false)).resolves.toEqual([
            path.join(link, '..foo.json'),
        ]);
    });

    it('awaits an async script', async () => {
        writeScript('instructions/async.mjs', `export default async () => ({ modified: ['x'], warnings: [] });`);

        await expect(runUninstallScript(project, 'instructions/async.mjs', false)).resolves.toEqual(['x']);
    });

    it('logs every warning of the script with the script name', async () => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        writeScript('instructions/warn.mjs', `export default () => ({ modified: [], warnings: ['a', 'b'] });`);

        await runUninstallScript(project, 'instructions/warn.mjs', false);

        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('instructions/warn.mjs: a');
        expect(warn).toHaveBeenCalledWith('instructions/warn.mjs: b');
    });

    it('lets an error of the script through', async () => {
        writeScript('instructions/boom.mjs', `export default () => { throw new Error('does not fit'); };`);

        await expect(runUninstallScript(project, 'instructions/boom.mjs', true)).rejects.toThrow('does not fit');
    });

    it('rejects a script that does not exist', async () => {
        await expect(runUninstallScript(project, 'instructions/missing.mjs', false)).rejects.toThrow(
            /"instructions\/missing.mjs" does not exist/
        );
    });

    it('rejects a script without a default function', async () => {
        writeScript('instructions/none.mjs', `export const uninstall = () => ({});`);

        await expect(runUninstallScript(project, 'instructions/none.mjs', false)).rejects.toThrow(
            /must export a default function/
        );
    });

    it.each([
        ['nothing', `export default () => undefined;`],
        ['no modified list', `export default () => ({ warnings: [] });`],
        ['no warnings list', `export default () => ({ modified: [] });`],
    ])('rejects a script that returns %s', async (_name, source) => {
        writeScript('instructions/shape.mjs', source);

        await expect(runUninstallScript(project, 'instructions/shape.mjs', false)).rejects.toThrow(
            /must return \{ modified: string\[\], warnings: string\[\] \}/
        );
    });

    describe('path safety', () => {
        const script = `export default () => ({ modified: [], warnings: [] });`;

        it('rejects a path that leaves the project', async () => {
            fs.writeFileSync(path.join(base, 'outside.mjs'), script);

            await expect(runUninstallScript(project, '../outside.mjs', false)).rejects.toThrow(
                /is outside the project directory/
            );
        });

        it('rejects a path into a sibling directory that shares the project name as prefix', async () => {
            fs.mkdirSync(path.join(base, 'project-evil'));
            fs.writeFileSync(path.join(base, 'project-evil', 'x.mjs'), script);

            await expect(runUninstallScript(project, '../project-evil/x.mjs', false)).rejects.toThrow(
                /is outside the project directory/
            );
        });

        it('rejects a script that is a symlink into a sibling directory that shares the project name as prefix', async () => {
            fs.mkdirSync(path.join(base, 'project-evil'));
            fs.writeFileSync(path.join(base, 'project-evil', 'x.mjs'), script);
            fs.mkdirSync(path.join(project, 'instructions'));
            fs.symlinkSync(path.join(base, 'project-evil', 'x.mjs'), path.join(project, 'instructions', 'link.mjs'));

            await expect(runUninstallScript(project, 'instructions/link.mjs', false)).rejects.toThrow(
                /resolves outside the project directory/
            );
        });

        it('rejects an absolute path even when it points inside the project', async () => {
            const inside = writeScript('instructions/in.mjs', script);

            await expect(runUninstallScript(project, inside, false)).rejects.toThrow(
                /is outside the project directory/
            );
        });

        it('rejects an absolute path', async () => {
            const outside = path.join(base, 'outside.mjs');
            fs.writeFileSync(outside, script);

            await expect(runUninstallScript(project, outside, false)).rejects.toThrow(
                /is outside the project directory/
            );
        });

        it('rejects a script that is a symlink to a file outside the project', async () => {
            fs.writeFileSync(path.join(base, 'outside.mjs'), script);
            fs.mkdirSync(path.join(project, 'instructions'));
            fs.symlinkSync(path.join(base, 'outside.mjs'), path.join(project, 'instructions', 'link.mjs'));

            await expect(runUninstallScript(project, 'instructions/link.mjs', false)).rejects.toThrow(
                /resolves outside the project directory/
            );
        });

        it('rejects a script below a symlinked directory that points outside the project', async () => {
            fs.mkdirSync(path.join(base, 'elsewhere'));
            fs.writeFileSync(path.join(base, 'elsewhere', 'x.mjs'), script);
            fs.symlinkSync(path.join(base, 'elsewhere'), path.join(project, 'instructions'));

            await expect(runUninstallScript(project, 'instructions/x.mjs', false)).rejects.toThrow(
                /resolves outside the project directory/
            );
        });
    });
});
