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
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileWouldChange, writeFileIfChanged } from './write-if-changed';

let directory: string;
let file: string;

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'write-if-changed-'));
    file = join(directory, 'nested', 'out.txt');
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('fileWouldChange', () => {
    it('reports a missing file without creating it or its directory', () => {
        expect(fileWouldChange(file, 'a')).toBe(true);
        expect(existsSync(file)).toBe(false);
        expect(existsSync(join(directory, 'nested'))).toBe(false);
    });

    it('reports whether the content differs and never writes', () => {
        writeFileIfChanged(file, 'a');
        expect(fileWouldChange(file, 'a')).toBe(false);
        expect(fileWouldChange(file, 'b')).toBe(true);
        expect(readFileSync(file, 'utf8')).toBe('a');
    });

    it('compares both texts through `normalize`', () => {
        const lowercase = (text: string) => text.toLowerCase();
        writeFileSync(join(directory, 'plain.txt'), 'Abc');
        expect(fileWouldChange(join(directory, 'plain.txt'), 'aBC', lowercase)).toBe(false);
        expect(fileWouldChange(join(directory, 'plain.txt'), 'abD', lowercase)).toBe(true);
    });

    it('treats a trailing newline as a change', () => {
        writeFileIfChanged(file, 'a\n');
        expect(fileWouldChange(file, 'a')).toBe(true);
    });
});

describe('writeFileIfChanged', () => {
    it('creates the file and its directory', () => {
        expect(writeFileIfChanged(file, 'a')).toBe(true);
        expect(readFileSync(file, 'utf8')).toBe('a');
    });

    it('leaves a file with the same content alone and rewrites one with different content', () => {
        writeFileIfChanged(file, 'a');
        const past = new Date(Date.now() - 60_000);
        utimesSync(file, past, past);
        expect(writeFileIfChanged(file, 'a')).toBe(false);
        expect(statSync(file).mtimeMs).toBeCloseTo(past.getTime(), -1);
        expect(writeFileIfChanged(file, 'b')).toBe(true);
        expect(readFileSync(file, 'utf8')).toBe('b');
        expect(statSync(file).mtimeMs).toBeGreaterThan(past.getTime() + 1000);
    });

    it('compares through `normalize`, and writes the text as given when it differs after normalizing', () => {
        const lowercase = (text: string) => text.toLowerCase();
        writeFileIfChanged(file, 'Abc');
        expect(writeFileIfChanged(file, 'aBC', lowercase)).toBe(false);
        expect(readFileSync(file, 'utf8')).toBe('Abc');
        expect(writeFileIfChanged(file, 'abD', lowercase)).toBe(true);
        expect(readFileSync(file, 'utf8')).toBe('abD');
    });

    it('treats a trailing newline as a change', () => {
        writeFileIfChanged(file, 'a\n');
        expect(writeFileIfChanged(file, 'a')).toBe(true);
        expect(readFileSync(file, 'utf8')).toBe('a');
        expect(writeFileIfChanged(file, 'a\n')).toBe(true);
    });
});
