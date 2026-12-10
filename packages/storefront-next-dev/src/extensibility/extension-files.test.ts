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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtensionMeta } from './extension-config';
import {
    assertExtensionFilesHoistable,
    assertExtensionFilesInstallable,
    assertExtensionFilesRemovable,
    copyExtensionFilesFromSource,
    hoistExtensionFiles,
    removeExtensionFiles,
    validateExtensionFiles,
} from './extension-files';

const meta = (overrides: Partial<ExtensionMeta> = {}): ExtensionMeta => ({
    name: 'X',
    description: 'x',
    installationInstructions: '',
    uninstallationInstructions: '',
    folder: 'x',
    dependencies: [],
    files: ['docs/README-X.md'],
    ...overrides,
});

describe('extension files', () => {
    let project: string;
    const write = (relative: string, content = 'doc') => {
        const target = path.join(project, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    };
    const exists = (relative: string) => fs.existsSync(path.join(project, relative));
    const read = (relative: string) => fs.readFileSync(path.join(project, relative), 'utf8');

    beforeEach(() => {
        project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-extension-files-')));
    });

    afterEach(() => {
        fs.rmSync(project, { recursive: true, force: true });
    });

    describe('validateExtensionFiles', () => {
        it('accepts an entry without files, file names and nested relative paths', () => {
            expect(() => validateExtensionFiles(meta({ files: undefined }))).not.toThrow();
            expect(() =>
                validateExtensionFiles(meta({ files: ['README-X.md', '..hidden.md', 'docs/guides/x.md'] }))
            ).not.toThrow();
        });

        it.each([
            '',
            '.',
            '..',
            '../x.md',
            'docs/../../x.md',
            'docs//x.md',
            'docs/./x.md',
            'docs/',
            '/etc/passwd',
            'docs\\x.md',
            'C:\\x.md',
            'C:x.md',
            'docs/x.md:stream',
        ])('refuses %j: a file is a relative path that stays below the project root', (entry) => {
            expect(() => validateExtensionFiles(meta({ files: [entry] }))).toThrow(/Extension file/);
        });

        it('refuses files that are not a list of strings', () => {
            expect(() => validateExtensionFiles(meta({ files: 'README-X.md' as unknown as string[] }))).toThrow(
                /list of relative paths/
            );
            expect(() => validateExtensionFiles(meta({ files: [1] as unknown as string[] }))).toThrow(/Extension file/);
        });
    });

    describe('hoistExtensionFiles', () => {
        it('moves the file from the extension folder to the same path in the project', () => {
            write('src/extensions/x/docs/README-X.md', 'hello');
            write('src/extensions/x/index.ts', 'export {};');

            const hoisted = hoistExtensionFiles(project, meta());

            expect(hoisted).toEqual([path.join(project, 'docs', 'README-X.md')]);
            expect(read('docs/README-X.md')).toBe('hello');
            expect(exists('src/extensions/x/docs/README-X.md')).toBe(false);
            expect(exists('src/extensions/x/index.ts')).toBe(true);
        });

        it('is not tied to docs: any project path works, nested ones included', () => {
            write('src/extensions/x/config/nested/x.json', '{}');

            expect(hoistExtensionFiles(project, meta({ files: ['config/nested/x.json'] }))).toEqual([
                path.join(project, 'config', 'nested', 'x.json'),
            ]);
            expect(read('config/nested/x.json')).toBe('{}');
            expect(exists('src/extensions/x/config')).toBe(false);
        });

        it('removes the directories the move empties, but keeps one that still holds files and the folder itself', () => {
            write('src/extensions/x/docs/README-X.md');
            hoistExtensionFiles(project, meta());
            expect(exists('src/extensions/x/docs')).toBe(false);
            expect(exists('src/extensions/x')).toBe(true);

            write('src/extensions/x/docs/README-X.md');
            write('src/extensions/x/docs/other.md');
            hoistExtensionFiles(project, meta());
            expect(exists('src/extensions/x/docs/other.md')).toBe(true);
        });

        it('rewrites the links of the moved files and the links to them, and nothing else', () => {
            write('docs/README-SCAPI.md');
            write(
                'src/extensions/x/docs/README-X.md',
                '[y](./README-Y.md) [scapi](../../../../docs/README-SCAPI.md) [ext](../../README.md)'
            );
            write('src/extensions/x/docs/README-Y.md', '[x](./README-X.md)');
            write(
                'AGENTS.md',
                '[x](./src/extensions/x/docs/README-X.md#a) [keep](./docs/README-SCAPI.md) [web](https://x.dev)'
            );
            write('docs/nested/page.md', '[y](../../src/extensions/x/docs/README-Y.md)');
            write('notes.txt', '[x](./src/extensions/x/docs/README-X.md)');

            hoistExtensionFiles(project, meta({ files: ['docs/README-X.md', 'docs/README-Y.md'] }));

            expect(read('docs/README-X.md')).toBe(
                '[y](./README-Y.md) [scapi](./README-SCAPI.md) [ext](../src/extensions/README.md)'
            );
            expect(read('docs/README-Y.md')).toBe('[x](./README-X.md)');
            expect(read('AGENTS.md')).toBe(
                '[x](./docs/README-X.md#a) [keep](./docs/README-SCAPI.md) [web](https://x.dev)'
            );
            expect(read('docs/nested/page.md')).toBe('[y](../README-Y.md)');
            expect(read('notes.txt')).toBe('[x](./src/extensions/x/docs/README-X.md)');
        });

        it('leaves the links of a project file alone that was kept, but points links to it at it', () => {
            write('docs/README-X.md', '[edited](./other.md) [up](../) [dir](./src/)');
            write('src/extensions/x/docs/README-X.md', '[ext](../../README.md)');
            write('AGENTS.md', '[x](./src/extensions/x/docs/README-X.md) [dir](./docs/) [up](../) [src](src/)');

            hoistExtensionFiles(project, meta());

            expect(read('docs/README-X.md')).toBe('[edited](./other.md) [up](../) [dir](./src/)');
            expect(read('AGENTS.md')).toBe('[x](./docs/README-X.md) [dir](./docs/) [up](../) [src](src/)');
        });

        it('points the links of a kept project file at the new place of another moved file', () => {
            write('docs/README-X.md', '[y](../src/extensions/x/docs/README-Y.md) [d](./docs/)');
            write('src/extensions/x/docs/README-X.md', 'shipped');
            write('src/extensions/x/docs/README-Y.md', 'y');

            hoistExtensionFiles(project, meta({ files: ['docs/README-X.md', 'docs/README-Y.md'] }));

            expect(read('docs/README-X.md')).toBe('[y](./README-Y.md) [d](./docs/)');
        });

        it('refuses an extension folder that is a symlink leading outside the extensions directory', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                fs.mkdirSync(path.join(outside, 'docs'));
                fs.writeFileSync(path.join(outside, 'docs/README-X.md'), 'elsewhere');
                fs.mkdirSync(path.join(project, 'src/extensions'), { recursive: true });
                fs.symlinkSync(outside, path.join(project, 'src/extensions/x'), 'junction');

                expect(() => hoistExtensionFiles(project, meta())).toThrow(
                    /"x" resolves outside the extensions directory/
                );
                expect(fs.existsSync(path.join(outside, 'docs/README-X.md'))).toBe(true);
                expect(exists('docs/README-X.md')).toBe(false);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });

        it('moves nothing when a later file would land outside the project', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                write('src/extensions/x/docs/README-X.md');
                write('src/extensions/x/other/README-Y.md');
                fs.symlinkSync(outside, path.join(project, 'other'), 'junction');

                expect(() =>
                    hoistExtensionFiles(project, meta({ files: ['docs/README-X.md', 'other/README-Y.md'] }))
                ).toThrow(/outside the project directory/);

                expect(exists('src/extensions/x/docs/README-X.md')).toBe(true);
                expect(exists('docs/README-X.md')).toBe(false);
                expect(fs.readdirSync(outside)).toEqual([]);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });

        it('is idempotent: a file that is not in the extension folder anymore is skipped', () => {
            write('docs/README-X.md', 'already there');
            write('src/extensions/x/index.ts', 'export {};');

            expect(hoistExtensionFiles(project, meta())).toEqual([]);
            expect(read('docs/README-X.md')).toBe('already there');
        });

        it('keeps the project file when it exists and drops the extension copy', () => {
            write('docs/README-X.md', 'edited by the project');
            write('src/extensions/x/docs/README-X.md', 'shipped');

            expect(hoistExtensionFiles(project, meta())).toEqual([]);
            expect(read('docs/README-X.md')).toBe('edited by the project');
            expect(exists('src/extensions/x/docs')).toBe(false);
        });

        it('does nothing for an extension without files or without a folder', () => {
            write('src/extensions/x/docs/README-X.md');

            expect(hoistExtensionFiles(project, meta({ files: undefined }))).toEqual([]);
            expect(hoistExtensionFiles(project, meta({ files: [] }))).toEqual([]);
            expect(hoistExtensionFiles(project, meta({ folder: '' }))).toEqual([]);
            expect(exists('docs')).toBe(false);
        });

        it('refuses a file that is not a relative path below the folder, before moving anything', () => {
            write('src/extensions/x.md', 'next to the extension folder');
            write('src/extensions/x/docs/README-X.md');

            expect(() => hoistExtensionFiles(project, meta({ files: ['docs/README-X.md', '../x.md'] }))).toThrow(
                /must be a relative path/
            );
            expect(exists('docs/README-X.md')).toBe(false);
            expect(exists('src/extensions/x/docs/README-X.md')).toBe(true);
            expect(exists('src/extensions/x.md')).toBe(true);
        });

        it('refuses a folder outside the extensions directory', () => {
            expect(() => hoistExtensionFiles(project, meta({ folder: '../..' }))).toThrow(/outside the extensions/);
        });

        it('refuses an entry that is a directory, before moving anything', () => {
            write('src/extensions/x/docs/README-X.md');
            write('src/extensions/x/guides/a.md');

            expect(() => hoistExtensionFiles(project, meta({ files: ['docs/README-X.md', 'guides'] }))).toThrow(
                /"guides" is not a file/
            );
            expect(exists('docs/README-X.md')).toBe(false);
            expect(exists('src/extensions/x/docs/README-X.md')).toBe(true);
            expect(exists('src/extensions/x/guides/a.md')).toBe(true);
        });

        // A file symlink needs a privilege on Windows that CI runners and most developers do not have.
        it.skipIf(process.platform === 'win32')('refuses a file that is a symlink leaving the extension folder', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                fs.writeFileSync(path.join(outside, 'secret.md'), 'secret');
                fs.mkdirSync(path.join(project, 'src/extensions/x/docs'), { recursive: true });
                fs.symlinkSync(
                    path.join(outside, 'secret.md'),
                    path.join(project, 'src/extensions/x/docs/README-X.md')
                );

                expect(() => hoistExtensionFiles(project, meta())).toThrow(/resolves outside the extension folder/);
                expect(exists('docs/README-X.md')).toBe(false);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });

        // The target resolves inside the extension folder where the link is, and outside the project where it is moved to:
        // the move shortens the path of the link's directory by `src/extensions/x`, so the same `..` steps reach further.
        it.skipIf(process.platform === 'win32')(
            'refuses a file that is a relative symlink, whose target leaves the project once it is moved',
            () => {
                const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-nested-')));
                try {
                    const nested = path.join(root, 'a', 'b', 'c', 'project');
                    const external = path.join(root, 'a', 'src', 'extensions', 'x', 'inside.md');
                    fs.mkdirSync(path.dirname(external), { recursive: true });
                    fs.writeFileSync(external, '[self](README-X.md)');
                    fs.mkdirSync(path.join(nested, 'src/extensions/x/docs'), { recursive: true });
                    fs.writeFileSync(path.join(nested, 'src/extensions/x/inside.md'), 'inside');
                    fs.symlinkSync(
                        '../../../../src/extensions/x/inside.md',
                        path.join(nested, 'src/extensions/x/docs/README-X.md')
                    );

                    expect(() => hoistExtensionFiles(nested, meta())).toThrow(/is a symlink/);
                    expect(fs.existsSync(path.join(nested, 'docs/README-X.md'))).toBe(false);
                    expect(fs.readFileSync(external, 'utf8')).toBe('[self](README-X.md)');
                } finally {
                    fs.rmSync(root, { recursive: true, force: true });
                }
            }
        );

        it('refuses a file below a directory that is a symlink leaving the extension folder', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                fs.writeFileSync(path.join(outside, 'README-X.md'), 'secret');
                fs.mkdirSync(path.join(project, 'src/extensions/x'), { recursive: true });
                fs.symlinkSync(outside, path.join(project, 'src/extensions/x/docs'), 'junction');

                expect(() => hoistExtensionFiles(project, meta())).toThrow(/resolves outside the extension folder/);
                expect(exists('docs/README-X.md')).toBe(false);
                expect(fs.existsSync(path.join(outside, 'README-X.md'))).toBe(true);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });

        it('refuses a destination directory that is a symlink leading outside the project', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                write('src/extensions/x/docs/README-X.md');
                fs.symlinkSync(outside, path.join(project, 'docs'), 'junction');

                expect(() => hoistExtensionFiles(project, meta())).toThrow(/outside the project directory/);
                expect(fs.readdirSync(outside)).toEqual([]);
                expect(exists('src/extensions/x/docs/README-X.md')).toBe(true);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });
    });

    describe('assertExtensionFilesRemovable', () => {
        it('accepts files that can be deleted and deletes none of them', () => {
            write('docs/README-X.md');

            expect(() => assertExtensionFilesRemovable(project, meta())).not.toThrow();
            expect(() => assertExtensionFilesRemovable(project, meta({ files: undefined }))).not.toThrow();
            expect(exists('docs/README-X.md')).toBe(true);
        });

        it('refuses a path that is not relative and a directory that leads outside the project', () => {
            expect(() => assertExtensionFilesRemovable(project, meta({ files: ['../x.md'] }))).toThrow(
                /must be a relative path/
            );

            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                fs.symlinkSync(outside, path.join(project, 'docs'), 'junction');

                expect(() => assertExtensionFilesRemovable(project, meta())).toThrow(/outside the project directory/);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });
    });

    describe('assertExtensionFilesHoistable', () => {
        it('accepts files that can be moved and moves none of them', () => {
            write('src/extensions/x/docs/README-X.md');

            expect(() => assertExtensionFilesHoistable(project, meta())).not.toThrow();
            expect(() => assertExtensionFilesHoistable(project, meta({ files: undefined }))).not.toThrow();
            expect(exists('src/extensions/x/docs/README-X.md')).toBe(true);
            expect(exists('docs/README-X.md')).toBe(false);
        });

        it('refuses what hoisting refuses', () => {
            write('src/extensions/x/guides/a.md');

            expect(() => assertExtensionFilesHoistable(project, meta({ files: ['guides'] }))).toThrow(
                /"guides" is not a file/
            );
        });
    });

    describe('assertExtensionFilesInstallable', () => {
        let source: string;

        beforeEach(() => {
            source = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-extension-source-')));
        });

        afterEach(() => {
            fs.rmSync(source, { recursive: true, force: true });
        });

        it('accepts a file in the extension folder of the source and one at its project path, and copies none', () => {
            fs.mkdirSync(path.join(source, 'src/extensions/x/docs'), { recursive: true });
            fs.writeFileSync(path.join(source, 'src/extensions/x/docs/README-X.md'), 'doc');
            fs.writeFileSync(path.join(source, 'README-Y.md'), 'doc');

            expect(() =>
                assertExtensionFilesInstallable(source, project, meta({ files: ['docs/README-X.md', 'README-Y.md'] }))
            ).not.toThrow();
            expect(fs.readdirSync(project)).toEqual([]);
        });

        it('refuses a file of the extension folder that hoisting would refuse', () => {
            fs.mkdirSync(path.join(source, 'src/extensions/x/guides'), { recursive: true });

            expect(() => assertExtensionFilesInstallable(source, project, meta({ files: ['guides'] }))).toThrow(
                /"guides" is not a file/
            );
        });

        it('refuses a file at its project path in the source that copying would refuse', () => {
            fs.mkdirSync(path.join(source, 'guides'));

            expect(() => assertExtensionFilesInstallable(source, project, meta({ files: ['guides'] }))).toThrow(
                /"guides" is not a file/
            );
        });

        it('refuses a list that is not relative paths', () => {
            expect(() => assertExtensionFilesInstallable(source, project, meta({ files: ['../x.md'] }))).toThrow(
                /must be a relative path/
            );
        });
    });

    describe('assertExtensionFilesRemovable directories', () => {
        it('refuses an entry that is a directory and leaves its content', () => {
            write('guides/a.md');

            expect(() => assertExtensionFilesRemovable(project, meta({ files: ['guides'] }))).toThrow(
                /"guides" is a directory/
            );
            expect(exists('guides/a.md')).toBe(true);
        });
    });

    describe('removeExtensionFiles', () => {
        it('deletes the declared files from the project and leaves the others', () => {
            write('docs/README-X.md');
            write('docs/README-OTHER.md');

            expect(removeExtensionFiles(project, meta())).toEqual([path.join(project, 'docs', 'README-X.md')]);
            expect(exists('docs/README-X.md')).toBe(false);
            expect(exists('docs/README-OTHER.md')).toBe(true);
        });

        it('tolerates a file that is not there, a directory that is not there and an extension without files', () => {
            expect(removeExtensionFiles(project, meta())).toEqual([]);
            expect(removeExtensionFiles(project, meta({ files: ['a/b/c.md'] }))).toEqual([]);
            expect(removeExtensionFiles(project, meta({ files: undefined }))).toEqual([]);
        });

        it('refuses a file that is not a relative path below the project root, before deleting anything', () => {
            write('docs/README-X.md');

            expect(() => removeExtensionFiles(project, meta({ files: ['docs/README-X.md', '../x.md'] }))).toThrow(
                /must be a relative path/
            );
            expect(exists('docs/README-X.md')).toBe(true);
        });

        it('refuses an entry that is a directory, before deleting anything', () => {
            write('docs/README-X.md');
            write('guides/a.md');

            expect(() => removeExtensionFiles(project, meta({ files: ['docs/README-X.md', 'guides'] }))).toThrow(
                /"guides" is a directory/
            );
            expect(exists('docs/README-X.md')).toBe(true);
            expect(exists('guides/a.md')).toBe(true);
        });

        it('refuses a directory that is a symlink leading outside the project', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                fs.writeFileSync(path.join(outside, 'README-X.md'), 'keep');
                fs.symlinkSync(outside, path.join(project, 'docs'), 'junction');

                expect(() => removeExtensionFiles(project, meta())).toThrow(/outside the project directory/);
                expect(fs.existsSync(path.join(outside, 'README-X.md'))).toBe(true);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });
    });

    describe('copyExtensionFilesFromSource', () => {
        let source: string;

        beforeEach(() => {
            source = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-extension-source-')));
        });

        afterEach(() => {
            fs.rmSync(source, { recursive: true, force: true });
        });

        const writeSource = (relative: string, content = 'doc') => {
            fs.mkdirSync(path.dirname(path.join(source, relative)), { recursive: true });
            fs.writeFileSync(path.join(source, relative), content);
        };

        it('copies the file from its project path in the source, links untouched, and keeps the source file', () => {
            writeSource('docs/README-X.md', '[a](./README-A.md)');

            copyExtensionFilesFromSource(source, project, meta());

            expect(read('docs/README-X.md')).toBe('[a](./README-A.md)');
            expect(fs.existsSync(path.join(source, 'docs/README-X.md'))).toBe(true);
        });

        it('skips a file the source does not have and one the project has', () => {
            writeSource('docs/README-Y.md', 'from source');
            write('docs/README-Y.md', 'edited by the project');

            copyExtensionFilesFromSource(source, project, meta({ files: ['docs/README-X.md', 'docs/README-Y.md'] }));

            expect(exists('docs/README-X.md')).toBe(false);
            expect(read('docs/README-Y.md')).toBe('edited by the project');
        });

        it('does nothing for an extension without files', () => {
            copyExtensionFilesFromSource(source, project, meta({ files: undefined }));

            expect(fs.readdirSync(project)).toEqual([]);
        });

        it('refuses a list that is not relative paths', () => {
            expect(() => copyExtensionFilesFromSource(source, project, meta({ files: ['../x.md'] }))).toThrow(
                /must be a relative path/
            );
        });

        it('refuses an entry that is a directory, and copies none of the files', () => {
            writeSource('docs/README-X.md');
            writeSource('guides/a.md');

            expect(() =>
                copyExtensionFilesFromSource(source, project, meta({ files: ['docs/README-X.md', 'guides'] }))
            ).toThrow(/"guides" is not a file/);
            expect(exists('docs/README-X.md')).toBe(false);
            expect(exists('guides')).toBe(false);
        });

        it('refuses a file below a directory of the source that is a symlink leaving it, and copies none', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                writeSource('docs/README-X.md');
                fs.writeFileSync(path.join(outside, 'README-Y.md'), 'secret');
                fs.symlinkSync(outside, path.join(source, 'other'), 'junction');

                expect(() =>
                    copyExtensionFilesFromSource(
                        source,
                        project,
                        meta({ files: ['docs/README-X.md', 'other/README-Y.md'] })
                    )
                ).toThrow(/resolves outside the source project/);
                expect(exists('docs/README-X.md')).toBe(false);
                expect(exists('other')).toBe(false);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });

        it('refuses a destination directory that is a symlink leading outside the project, and copies none', () => {
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                writeSource('docs/README-X.md');
                writeSource('other/README-Y.md');
                fs.symlinkSync(outside, path.join(project, 'other'), 'junction');

                expect(() =>
                    copyExtensionFilesFromSource(
                        source,
                        project,
                        meta({ files: ['docs/README-X.md', 'other/README-Y.md'] })
                    )
                ).toThrow(/outside the project directory/);
                expect(exists('docs/README-X.md')).toBe(false);
                expect(fs.readdirSync(outside)).toEqual([]);
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });
    });
});
