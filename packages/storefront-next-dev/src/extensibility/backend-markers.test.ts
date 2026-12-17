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
import { describe, expect, it } from 'vitest';
import { stripBackendMarkers } from './backend-markers';

describe('backend markers', () => {
    it.each(['b2c', 'b2b'] as const)('retains unmarked source byte-for-byte for %s', (backend) => {
        const source = 'const shared = true;\r\n// regular comment\r\n';
        expect(stripBackendMarkers(source, backend, 'source.ts')).toBe(source);
    });

    it.each(['b2c', 'b2b'] as const)('keeps exactly the selected %s lines and removes markers', (backend) => {
        const source = [
            'const shared = true;',
            '// @sfdc-backend-line b2c',
            'const retail = true;',
            '/* @sfdc-backend-line b2b */',
            'const business = true;',
            '',
        ].join('\n');
        expect(stripBackendMarkers(source, backend, 'source.ts')).toBe(
            `const shared = true;\nconst ${backend === 'b2c' ? 'retail' : 'business'} = true;\n`
        );
    });

    it('does not release an excluded parent when a nested included block closes', () => {
        const source = [
            '// @sfdc-backend-block-start b2c',
            'retailBefore();',
            '// @sfdc-backend-block-start b2b',
            'nested();',
            '// @sfdc-backend-block-end b2b',
            'retailAfter();',
            '// @sfdc-backend-block-end b2c',
            'shared();',
        ].join('\n');
        expect(stripBackendMarkers(source, 'b2b', 'nested.ts')).toBe('shared();');
        expect(stripBackendMarkers(source, 'b2c', 'nested.ts')).toBe('retailBefore();\nretailAfter();\nshared();');
    });

    it('handles JSX marker comments without leaving empty comment wrappers', () => {
        const source = [
            '<>',
            '  {/* @sfdc-backend-block-start b2c */}',
            '  <Retail />',
            '  {/* @sfdc-backend-block-end b2c */}',
            '  {/* @sfdc-backend-line b2b */}',
            '  <Native />',
            '</>',
        ].join('\n');
        expect(stripBackendMarkers(source, 'b2b', 'component.tsx')).toBe('<>\n  <Native />\n</>');
    });

    it('preserves CRLF and keeps selected file contents while deleting excluded files', () => {
        const source = '// @sfdc-backend-file b2b\r\nexport const native = true;\r\n';
        expect(stripBackendMarkers(source, 'b2b', 'native.ts')).toBe('export const native = true;\r\n');
        expect(stripBackendMarkers(source, 'b2c', 'native.ts')).toBeNull();
    });

    it('selects Markdown and HTML with standalone HTML comments', () => {
        const source =
            '# Shared\n<!-- @sfdc-backend-block-start b2c -->\nCallback setup\n<!-- @sfdc-backend-block-end b2c -->\n';
        expect(stripBackendMarkers(source, 'b2b', 'setup.md')).toBe('# Shared\n');
        expect(stripBackendMarkers(source, 'b2c', 'setup.md')).toBe('# Shared\nCallback setup\n');
        expect(stripBackendMarkers('<!-- @sfdc-backend-file b2c -->\n# Callback', 'b2b', 'callback.md')).toBeNull();
        expect(() => stripBackendMarkers('<!-- @sfdc-backend-block-start b2c -->\nText', 'b2b', 'bad.md')).toThrow(
            'Unclosed'
        );
    });

    it.each([
        '// @sfdc-backend-line both\nsource();',
        '// @sfdc-backend-block-start b2c\nsource();',
        '// @sfdc-backend-block-end b2c',
        '// @sfdc-backend-block-start b2c\n// @sfdc-backend-block-end b2b',
        '// @sfdc-backend-file b2b\n// @sfdc-backend-file b2c',
        '// @sfdc-backend-line b2c',
        '// @sfdc-backend-line b2c\n',
        '// @sfdc-backend-line b2c\n// @sfdc-backend-block-start b2b\nsource();\n// @sfdc-backend-block-end b2b',
        '// @sfdc-backend-typo b2c\nsource();',
        '// @sfdc-extension-line OPTIONAL\n// @sfdc-backend-line b2b\nsource();',
        '// @sfdc-backend-line b2b\n// @sfdc-extension-block-start OPTIONAL\nsource();\n// @sfdc-extension-block-end OPTIONAL',
    ])('rejects malformed or ambiguous markers even in excluded code: %s', (source) => {
        expect(() => stripBackendMarkers(source, 'b2b', 'invalid.ts')).toThrow('Backend marker error in invalid.ts');
    });

    it('ignores a marker name inside a quoted source string', () => {
        const source = 'const example = "@sfdc-backend-line b2c";';
        expect(stripBackendMarkers(source, 'b2b', 'example.ts')).toBe(source);
    });
});
