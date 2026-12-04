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
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GENERATED_MARKER, generatedHeader } from './generated-header';
import { pruneGeneratedModules } from './prune-modules';

let directory: string;

const generated = `${generatedHeader(2026)}export {};\n`;

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'prune-modules-'));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('pruneGeneratedModules', () => {
    it('deletes generated modules that are not current and returns their absolute paths', () => {
        writeFileSync(join(directory, 'Old.ts'), generated);
        writeFileSync(join(directory, 'Kept.ts'), generated);
        expect(pruneGeneratedModules(directory, new Set(['Kept.ts']))).toEqual([join(directory, 'Old.ts')]);
        expect(existsSync(join(directory, 'Old.ts'))).toBe(false);
        expect(existsSync(join(directory, 'Kept.ts'))).toBe(true);
    });

    it('keeps files without the generated marker, files of other types and subdirectories', () => {
        writeFileSync(join(directory, 'HandWritten.ts'), 'export const x = 1;\n');
        writeFileSync(join(directory, 'notes.md'), generated);
        mkdirSync(join(directory, 'nested.ts'));
        writeFileSync(join(directory, 'nested.ts', 'Old.ts'), generated);
        expect(pruneGeneratedModules(directory, new Set())).toEqual([]);
        expect(existsSync(join(directory, 'HandWritten.ts'))).toBe(true);
        expect(existsSync(join(directory, 'notes.md'))).toBe(true);
        expect(existsSync(join(directory, 'nested.ts', 'Old.ts'))).toBe(true);
    });
    it('keeps a file that only quotes the marker outside its header', () => {
        writeFileSync(join(directory, 'Notes.ts'), `// ${GENERATED_MARKER}\nexport const x = 1;\n`);
        writeFileSync(join(directory, 'Quote.ts'), `export const text = ${JSON.stringify(generated)};\n`);
        expect(pruneGeneratedModules(directory, new Set())).toEqual([]);
        expect(existsSync(join(directory, 'Notes.ts'))).toBe(true);
        expect(existsSync(join(directory, 'Quote.ts'))).toBe(true);
    });

    it('recognizes a generated module with CRLF line endings and any header year', () => {
        writeFileSync(join(directory, 'Old.ts'), `${generatedHeader(1999)}export {};\n`.replace(/\n/g, '\r\n'));
        expect(pruneGeneratedModules(directory, new Set())).toEqual([join(directory, 'Old.ts')]);
    });

    describe('dryRun', () => {
        it('returns the stale modules and deletes none', () => {
            writeFileSync(join(directory, 'Old.ts'), generated);
            writeFileSync(join(directory, 'Kept.ts'), generated);
            expect(pruneGeneratedModules(directory, new Set(['Kept.ts']), { dryRun: true })).toEqual([
                join(directory, 'Old.ts'),
            ]);
            expect(existsSync(join(directory, 'Old.ts'))).toBe(true);
        });

        it('finds nothing in a directory that does not exist', () => {
            expect(pruneGeneratedModules(join(directory, 'missing'), new Set(), { dryRun: true })).toEqual([]);
        });
    });

    describe('a module whose name differs from a current one only in case', () => {
        const insensitive = (() => {
            const probe = mkdtempSync(join(tmpdir(), 'prune-case-'));
            try {
                writeFileSync(join(probe, 'a'), '');
                return existsSync(join(probe, 'A'));
            } finally {
                rmSync(probe, { recursive: true, force: true });
            }
        })();

        /** `getCart.ts` and `GetCart.ts` as one file: the same entry on a case-insensitive file system, a hard link elsewhere. */
        function alias() {
            writeFileSync(join(directory, 'getCart.ts'), generated);
            if (!insensitive) linkSync(join(directory, 'getCart.ts'), join(directory, 'GetCart.ts'));
        }

        it('keeps the file under the current name instead of deleting what was just written', () => {
            alias();
            expect(pruneGeneratedModules(directory, new Set(['GetCart.ts']))).toEqual([]);
            expect(readdirSync(directory)).toEqual(['GetCart.ts']);
        });

        it('does not rename the file under a dry run', () => {
            alias();
            const before = readdirSync(directory);
            expect(pruneGeneratedModules(directory, new Set(['GetCart.ts']), { dryRun: true })).toEqual([]);
            expect(readdirSync(directory)).toEqual(before);
        });

        it('still deletes a different file that only has a similar name', () => {
            writeFileSync(join(directory, 'getCart.ts'), generated);
            expect(pruneGeneratedModules(directory, new Set(['getCarts.ts']))).toEqual([join(directory, 'getCart.ts')]);
        });

        it.skipIf(insensitive)('deletes a stale file whose current case variant is not written yet', () => {
            writeFileSync(join(directory, 'getCart.ts'), generated);
            expect(pruneGeneratedModules(directory, new Set(['GetCart.ts']))).toEqual([join(directory, 'getCart.ts')]);
        });

        it.skipIf(insensitive)('deletes the old file when the case variants are two files', () => {
            writeFileSync(join(directory, 'getCart.ts'), generated);
            writeFileSync(join(directory, 'GetCart.ts'), generated);
            expect(pruneGeneratedModules(directory, new Set(['GetCart.ts']))).toEqual([join(directory, 'getCart.ts')]);
            expect(readdirSync(directory)).toEqual(['GetCart.ts']);
        });
    });
});
