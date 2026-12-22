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
import { approveExceptions, readExceptions, writeExceptions } from './schema-exceptions';
import type { SchemaException } from './schema-diff';

const ENTRY: SchemaException = { type: 'FIELD_REMOVED', path: 'Query.legacy', message: 'removed', approved: false };

let directory: string;
let file: string;

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'schema-exceptions-'));
    file = join(directory, 'nested', 'schema.exceptions.json');
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('schema exceptions file', () => {
    it('reads no exceptions when the file does not exist', () => {
        expect(readExceptions(file)).toEqual([]);
    });

    it('writes the exceptions as formatted JSON, creating the directory, and reads them back', () => {
        const entries = [ENTRY, { ...ENTRY, path: 'Query.other', approved: true, reason: 'clients migrated' }];
        writeExceptions(file, entries);
        expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(entries, null, 2)}\n`);
        expect(readExceptions(file)).toEqual(entries);
    });

    it('leaves an identical file untouched, so a watcher sees no change', () => {
        writeExceptions(file, [ENTRY]);
        const past = new Date(Date.now() - 60_000);
        utimesSync(file, past, past);
        writeExceptions(file, [ENTRY]);
        expect(statSync(file).mtimeMs).toBeCloseTo(past.getTime(), -1);
        writeExceptions(file, [{ ...ENTRY, approved: true }]);
        expect(statSync(file).mtimeMs).toBeGreaterThan(past.getTime() + 1000);
    });

    it('removes the file when there is nothing left to keep, and tolerates a missing one', () => {
        writeExceptions(file, [ENTRY]);
        writeExceptions(file, []);
        expect(existsSync(file)).toBe(false);
        expect(() => writeExceptions(file, [])).not.toThrow();
    });

    it('rejects a file that is not JSON, naming the file', () => {
        writeExceptions(file, [ENTRY]);
        writeFileSync(file, '{ nope');
        expect(() => readExceptions(file)).toThrow(`${file}: not valid JSON`);
    });

    it.each([
        ['an object instead of a list', '{}'],
        ['an entry that is not an object', '[1]'],
        ['an entry without approved', JSON.stringify([{ type: 'a', path: 'b', message: 'c' }])],
        ['an entry with a non-string message', JSON.stringify([{ type: 'a', path: 'b', message: 1, approved: true }])],
        ['a non-string reason', JSON.stringify([{ ...ENTRY, reason: 1 }])],
        ['a null entry', '[null]'],
        ['one invalid entry after a valid one', JSON.stringify([ENTRY, { ...ENTRY, approved: 'yes' }])],
        ['a non-string type', JSON.stringify([{ ...ENTRY, type: 1 }])],
        ['a non-string path', JSON.stringify([{ ...ENTRY, path: 1 }])],
        ['a non-boolean approved', JSON.stringify([{ ...ENTRY, approved: 'true' }])],
    ])('rejects %s', (_name, content) => {
        writeExceptions(file, [ENTRY]);
        writeFileSync(file, content);
        expect(() => readExceptions(file)).toThrow(`${file}: expected a list of { type, path, message, approved }`);
    });
});

describe('approveExceptions', () => {
    const OTHER: SchemaException = { ...ENTRY, path: 'Query.other', message: 'other removed' };

    it('approves every entry with all', () => {
        expect(approveExceptions([ENTRY, OTHER], { all: true }).map((entry) => entry.approved)).toEqual([true, true]);
    });

    it('approves only the entries on the given paths and leaves the rest untouched', () => {
        const result = approveExceptions([ENTRY, OTHER], { paths: ['Query.other'] });
        expect(result).toEqual([ENTRY, { ...OTHER, approved: true }]);
    });

    it('approves every entry on a path when several changes share it', () => {
        const same = { ...ENTRY, message: 'argument removed' };
        expect(approveExceptions([ENTRY, same], { paths: ['Query.legacy'] }).every((entry) => entry.approved)).toBe(
            true
        );
    });

    it('records the reason on the approved entries and keeps an earlier reason when none is given', () => {
        const withReason = { ...OTHER, reason: 'earlier' };
        const result = approveExceptions([ENTRY, withReason], { all: true, reason: 'clients migrated' });
        expect(result.map((entry) => entry.reason)).toEqual(['clients migrated', 'clients migrated']);
        expect(approveExceptions([withReason], { all: true })[0].reason).toBe('earlier');
        expect(approveExceptions([ENTRY], { all: true })[0]).not.toHaveProperty('reason');
    });

    it('records the reason on the selected entries only', () => {
        const result = approveExceptions([ENTRY, OTHER], { paths: ['Query.other'], reason: 'clients migrated' });
        expect(result[0]).not.toHaveProperty('reason');
        expect(result[1].reason).toBe('clients migrated');
    });

    it('does not touch the input', () => {
        approveExceptions([ENTRY], { all: true, reason: 'x' });
        expect(ENTRY).toEqual({ type: 'FIELD_REMOVED', path: 'Query.legacy', message: 'removed', approved: false });
    });

    it('rejects a path that matches no entry, naming it', () => {
        expect(() => approveExceptions([ENTRY], { paths: ['Query.legacy', 'Query.nope'] })).toThrow(
            'No pending breaking change on Query.nope'
        );
    });

    it('rejects a call that selects nothing', () => {
        expect(() => approveExceptions([ENTRY], {})).toThrow('Select the changes to approve');
        expect(() => approveExceptions([ENTRY], { paths: [] })).toThrow('Select the changes to approve');
    });
});
