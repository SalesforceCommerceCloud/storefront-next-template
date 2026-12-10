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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findMarkdownFiles, pathKey, relocateLinks, relocateLinksInFile } from './markdown-links';

describe('markdown links', () => {
    let root: string;
    const at = (...segments: string[]) => path.join(root, ...segments);
    const fromDirectory = () => at('src', 'extensions', 'x', 'docs');
    const toDirectory = () => at('docs');
    const moved = () => new Map([[pathKey(path.join(fromDirectory(), 'README-B.md')), at('docs', 'README-B.md')]]);
    const relocate = (content: string) => relocateLinks(content, fromDirectory(), toDirectory(), moved());

    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-markdown-links-')));
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    describe('relocateLinks', () => {
        it('keeps a link to another moved file and to a sibling that stays valid as it is', () => {
            expect(relocate('[b](./README-B.md#part) and [b](README-B.md)')).toBe(
                '[b](./README-B.md#part) and [b](README-B.md)'
            );
        });

        it('points a link to a file outside the moved set at the same file from the new place', () => {
            expect(relocate('[scapi](../../../../docs/README-SCAPI.md#top)')).toBe('[scapi](./README-SCAPI.md#top)');
            expect(relocate('[ext](../../README.md)')).toBe('[ext](../src/extensions/README.md)');
            expect(relocate('![img](./diagram.png?raw=1)')).toBe('![img](../src/extensions/x/docs/diagram.png?raw=1)');
        });

        it('rewrites reference definitions and angle-bracket targets and keeps titles', () => {
            expect(relocate('[a]: ../../../../docs/README-A.md\n[b](<../../../../docs/README-B.md> "T")')).toBe(
                '[a]: ./README-A.md\n[b](<./README-B.md> "T")'
            );
        });

        it('leaves urls, absolute paths, fragments, escapes and parentheses untouched', () => {
            const kept = [
                '[a](https://example.com/a.md)',
                '[b](mailto:a@example.com)',
                '[c](/docs/a.md)',
                '[d](#section)',
                '[e](../a%20b.md)',
                '[f](../a_(b).md)',
                '[g]()',
            ].join('\n');

            expect(relocate(kept)).toBe(kept);
        });

        it('leaves fenced code blocks untouched and resumes after them', () => {
            const content = '```md\n[a](../../README.md)\n```\n~~~\n[a](../../README.md)\n~~~\n[a](../../README.md)';

            expect(relocate(content)).toBe(
                '```md\n[a](../../README.md)\n```\n~~~\n[a](../../README.md)\n~~~\n[a](../src/extensions/README.md)'
            );
        });

        it('stays inside a fence that a shorter or different fence line does not close', () => {
            const content = '````\n```\n[a](../../README.md)\n~~~~\n[a](../../README.md)\n````';

            expect(relocate(content)).toBe(content);
        });

        it('points a link to the directory the file moves into at that directory', () => {
            expect(relocate('[d](../../../../docs/) [d](../../../../docs#top) [d](../../../../docs/?x=1)')).toBe(
                '[d](./) [d](./#top) [d](./?x=1)'
            );
        });

        it('keeps line endings', () => {
            expect(relocate('[a](../../README.md)\r\nx\r\n')).toBe('[a](../src/extensions/README.md)\r\nx\r\n');
        });

        it('rewrites only the links to a moved file when the directory stays the same', () => {
            const directory = at('src');
            const map = new Map([[pathKey(at('src', 'old.md')), at('docs', 'new.md')]]);

            expect(relocateLinks('[o](./old.md) [k](./keep.md)', directory, directory, map)).toBe(
                '[o](../docs/new.md) [k](./keep.md)'
            );
        });
    });

    describe('relocateLinks in place', () => {
        it('leaves every link that does not lead to a moved file exactly as written', () => {
            const directory = at('src');
            const map = new Map([[pathKey(at('src', 'old.md')), at('docs', 'new.md')]]);
            const content = '[d](./docs/) [u](../) [s](sub/) [e](<../x/> "T")\n[r]: ./docs/';

            expect(relocateLinks(content, directory, directory, map)).toBe(content);
        });
    });

    describe('footnotes', () => {
        it('does not treat a footnote definition as a reference definition', () => {
            expect(relocate('[^1]: ../../README.md\n[a]: ../../README.md')).toBe(
                '[^1]: ../../README.md\n[a]: ../src/extensions/README.md'
            );
        });
    });

    describe('findMarkdownFiles', () => {
        it('lists md and mdc files, and skips node_modules, .git, symlinks and other types', () => {
            const write = (relative: string) => {
                fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
                fs.writeFileSync(at(relative), 'x');
            };
            write('AGENTS.md');
            write('docs/a.md');
            write('.cursor/rules/r.mdc');
            write('src/notes.txt');
            write('node_modules/p/README.md');
            write('.git/x.md');
            const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-outside-')));
            try {
                fs.writeFileSync(path.join(outside, 'o.md'), 'x');
                fs.symlinkSync(outside, at('linked'), 'junction');

                expect(findMarkdownFiles(root).sort()).toEqual(
                    [at('.cursor/rules/r.mdc'), at('AGENTS.md'), at('docs/a.md')].sort()
                );
            } finally {
                fs.rmSync(outside, { recursive: true, force: true });
            }
        });
    });

    describe('relocateLinksInFile', () => {
        it('rewrites the file and reports whether it changed', () => {
            const file = at('a.md');
            fs.writeFileSync(file, '[a](./src/old.md)');
            const map = new Map([[pathKey(at('src', 'old.md')), at('docs', 'new.md')]]);

            expect(relocateLinksInFile(file, root, root, map)).toBe(true);
            expect(fs.readFileSync(file, 'utf8')).toBe('[a](./docs/new.md)');
            expect(relocateLinksInFile(file, root, root, map)).toBe(false);
        });
    });
});
