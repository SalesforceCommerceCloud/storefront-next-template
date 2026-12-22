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
import { describe, expect, it, vi } from 'vitest';
import { trimSource } from './trim-source';

const states = { SFDC_EXT_A: true, SFDC_EXT_B: false };

describe('trimSource', () => {
    it('returns a source without markers unchanged', () => {
        expect(trimSource('const a = 1;\n', states, 'a.ts')).toEqual({ removed: false, source: 'const a = 1;\n' });
    });

    it('removes a file guarded by the file marker of a disabled extension', () => {
        expect(trimSource('// @sfdc-extension-file SFDC_EXT_B\nexport {};\n', states, 'b.ts')).toEqual({
            removed: true,
            extension: 'SFDC_EXT_B',
        });
    });

    it('keeps a file guarded by the file marker of an enabled extension', () => {
        const source = '// @sfdc-extension-file SFDC_EXT_A\nexport {};\n';
        expect(trimSource(source, states, 'a.ts')).toEqual({ removed: false, source });
    });

    it('removes the marker line and the line below for a disabled extension only', () => {
        const source = [
            '// @sfdc-extension-line SFDC_EXT_B',
            "import b from './b';",
            '// @sfdc-extension-line SFDC_EXT_A',
            "import a from './a';",
        ].join('\n');
        expect(trimSource(source, states, 'x.ts')).toEqual({
            removed: false,
            source: ['// @sfdc-extension-line SFDC_EXT_A', "import a from './a';"].join('\n'),
        });
    });

    it.each(['EXT$OFF', 'EXT(OFF'])('takes the extension key %s literally', (key) => {
        const source = [`// @sfdc-extension-line ${key}`, "import off from './off';", 'const a = 1;'].join('\n');
        expect(trimSource(source, { [key]: false }, 'x.ts')).toEqual({ removed: false, source: 'const a = 1;' });
    });

    it('removes a block of a disabled extension including its markers', () => {
        const source = [
            'before',
            '// @sfdc-extension-block-start SFDC_EXT_B',
            'inside',
            '// @sfdc-extension-block-end SFDC_EXT_B',
            'after',
        ].join('\n');
        expect(trimSource(source, states, 'x.ts')).toEqual({ removed: false, source: 'before\nafter' });
    });

    it('keeps a block of an enabled extension, markers included', () => {
        const source = [
            'before',
            '// @sfdc-extension-block-start SFDC_EXT_A',
            'inside',
            '// @sfdc-extension-block-end SFDC_EXT_A',
            'after',
        ].join('\n');
        expect(trimSource(source, states, 'x.ts')).toEqual({ removed: false, source });
    });

    it('throws for an end marker without a start marker', () => {
        expect(() => trimSource('// @sfdc-extension-block-end SFDC_EXT_B\n', states, 'x.ts')).toThrow(
            /without a matching start marker/
        );
    });

    it('throws for a block that is never closed', () => {
        expect(() => trimSource('// @sfdc-extension-block-start SFDC_EXT_A\nx\n', states, 'x.ts')).toThrow(
            /Unclosed end marker found in x\.ts: SFDC_EXT_A/
        );
    });

    it('warns about a file marker and a block marker that name no known extension, and keeps the source', () => {
        const warn = vi.fn();
        const source = [
            '// @sfdc-extension-file SFDC_EXT_UNKNOWN',
            '// @sfdc-extension-block-start SFDC_EXT_UNKNOWN',
            'SFDC_EXT_A',
        ].join('\n');

        expect(trimSource(source, states, 'x.ts', { warn })).toEqual({ removed: false, source });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('x.ts is marked with // @sfdc-extension-file'));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unknown marker found in x.ts'));
        expect(trimSource(source, states, 'x.ts')).toEqual({ removed: false, source });
    });

    it('throws when an end marker closes a different extension than the open block', () => {
        const source = ['// @sfdc-extension-block-start SFDC_EXT_A', '// @sfdc-extension-block-end SFDC_EXT_B'].join(
            '\n'
        );
        expect(() => trimSource(source, states, 'x.ts')).toThrow(
            /expected end marker for SFDC_EXT_A but got SFDC_EXT_B/
        );
    });

    it('drops a nested block together with its disabled parent', () => {
        const source = [
            '// @sfdc-extension-block-start SFDC_EXT_B',
            '// @sfdc-extension-block-start SFDC_EXT_A',
            'inside',
            '// @sfdc-extension-block-end SFDC_EXT_A',
            '// @sfdc-extension-block-end SFDC_EXT_B',
            'after',
        ].join('\n');
        expect(trimSource(source, states, 'x.ts')).toEqual({ removed: false, source: 'after' });
    });

    it('drops a disabled block nested in an enabled one and keeps the enabled markers and code', () => {
        const source = [
            '// @sfdc-extension-block-start SFDC_EXT_A',
            'outer',
            '// @sfdc-extension-block-start SFDC_EXT_B',
            'inner',
            '// @sfdc-extension-block-end SFDC_EXT_B',
            'tail',
            '// @sfdc-extension-block-end SFDC_EXT_A',
        ].join('\n');
        expect(trimSource(source, states, 'x.ts')).toEqual({
            removed: false,
            source: [
                '// @sfdc-extension-block-start SFDC_EXT_A',
                'outer',
                'tail',
                '// @sfdc-extension-block-end SFDC_EXT_A',
            ].join('\n'),
        });
    });

    describe('with preserveLines', () => {
        const source = [
            '// @sfdc-extension-line SFDC_EXT_B',
            "import b from './b';",
            'keep',
            '// @sfdc-extension-block-start SFDC_EXT_B',
            'inside',
            '// @sfdc-extension-block-end SFDC_EXT_B',
            'end',
        ].join('\n');

        it('leaves an empty line for every removed line, so the other lines keep their numbers', () => {
            const result = trimSource(source, states, 'x.ts', { preserveLines: true });
            expect(result).toEqual({ removed: false, source: ['', '', 'keep', '', '', '', 'end'].join('\n') });
        });

        it('does not add lines past the end when the marker is on the last line', () => {
            const result = trimSource('keep\n// @sfdc-extension-line SFDC_EXT_B', states, 'x.ts', {
                preserveLines: true,
            });
            expect(result).toEqual({ removed: false, source: 'keep\n' });
        });
    });
});
