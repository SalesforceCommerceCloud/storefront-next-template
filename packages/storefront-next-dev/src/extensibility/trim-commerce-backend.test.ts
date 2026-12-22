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
import trimExtensions, { trimCommerceBackend } from './trim-extensions';
import type { ExtensionConfig } from './dependency-utils';

describe('backend stripping on a generated project', () => {
    let directory: string;
    const write = (file: string, source: string) => {
        const destination = path.join(directory, file);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, source);
        return destination;
    };
    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-backend-'));
    });
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

    it('defaults to B2C, keeps unmarked source unchanged and works without optional extensions', () => {
        const shared = write('src/shared.ts', 'export const shared="unchanged";\n');
        const retail = write('src/retail.ts', '// @sfdc-backend-file b2c\nexport const retail = true;\n');
        const native = write('src/native.ts', '// @sfdc-backend-file b2b\nexport const native = true;\n');
        trimCommerceBackend(directory);
        expect(fs.readFileSync(shared, 'utf8')).toBe('export const shared="unchanged";\n');
        expect(fs.readFileSync(retail, 'utf8')).not.toContain('@sfdc-backend');
        expect(fs.existsSync(native)).toBe(false);
    });

    it('retains the selected B2B implementation at the same relative path and ignores dependencies/git/symlinks', () => {
        const selected = write('src/cart.ts', '// @sfdc-backend-file b2b\nexport const cart = "native";\n');
        const dependency = write(
            'node_modules/library/source.ts',
            '// @sfdc-backend-file b2c\nexport const dependency = true;\n'
        );
        const git = write('.git/source.ts', '// @sfdc-backend-file b2c\nexport const git = true;\n');
        fs.symlinkSync(dependency, path.join(directory, 'src/linked.ts'));
        trimCommerceBackend(directory, 'b2b');
        expect(fs.readFileSync(selected, 'utf8')).toContain('native');
        expect(fs.readFileSync(dependency, 'utf8')).toContain('@sfdc-backend-file b2c');
        expect(fs.existsSync(git)).toBe(true);
        expect(fs.lstatSync(path.join(directory, 'src/linked.ts')).isSymbolicLink()).toBe(true);
    });

    it('validates all fences before writing or deleting any source', () => {
        const first = write('a.ts', '// @sfdc-backend-file b2c\nexport const a = true;\n');
        const second = write('z.ts', '// @sfdc-backend-block-start both\nexport const z = true;\n');
        expect(() => trimCommerceBackend(directory, 'b2b')).toThrow('Backend marker error');
        expect(fs.readFileSync(first, 'utf8')).toContain('@sfdc-backend-file');
        expect(fs.readFileSync(second, 'utf8')).toContain('both');
    });

    it('removes callback documentation and selects HTML fixtures without touching unmarked docs', () => {
        const doc = write('docs/callback.md', '<!-- @sfdc-backend-file b2c -->\n# Callback setup\n');
        const html = write(
            '.storybook/preview-head.html',
            '<script>\n// @sfdc-backend-line b2c\ncallback();\nshared();\n</script>\n'
        );
        const shared = write('docs/shared.md', '# Shared\n');
        trimCommerceBackend(directory, 'b2b');
        expect(fs.existsSync(doc)).toBe(false);
        expect(fs.readFileSync(html, 'utf8')).toBe('<script>\nshared();\n</script>\n');
        expect(fs.readFileSync(shared, 'utf8')).toBe('# Shared\n');
    });

    it('selects ownership from the winning overlay, including an unmarked shared replacement', () => {
        const canonical = write('canonical/cart.ts', '// @sfdc-backend-file b2c\nexport const cart = "retail";\n');
        const overlay = write('overlay/cart.ts', '// @sfdc-backend-file b2b\nexport const cart = "native";\n');
        const output = path.join(directory, 'output');
        fs.mkdirSync(output);
        for (const replacement of [overlay, write('overlay/shared.ts', 'export const cart = "shared";\n')]) {
            fs.copyFileSync(canonical, path.join(output, 'cart.ts'));
            fs.copyFileSync(replacement, path.join(output, 'cart.ts'));
            trimCommerceBackend(output, 'b2b');
            expect(fs.readFileSync(path.join(output, 'cart.ts'), 'utf8')).toContain(
                replacement === overlay ? 'native' : 'shared'
            );
        }
        expect(fs.readFileSync(canonical, 'utf8')).toContain('@sfdc-backend-file b2c');
    });

    it('composes with optional-extension stripping and removes unsupported extension folders', async () => {
        const config = {
            extensions: {
                RETAIL: {
                    name: 'Retail',
                    description: '',
                    folder: 'retail',
                    dependencies: [],
                },
            },
        } as unknown as ExtensionConfig;
        const root = write(
            'src/root.ts',
            [
                'export const shared = true;',
                '// @sfdc-backend-block-start b2c',
                '// @sfdc-extension-block-start RETAIL',
                'export const retail = true;',
                '// @sfdc-extension-block-end RETAIL',
                '// @sfdc-backend-block-end b2c',
                '// @sfdc-extension-block-start RETAIL',
                '// @sfdc-backend-line b2b',
                'export const optionalNative = true;',
                '// @sfdc-extension-block-end RETAIL',
                '',
            ].join('\n')
        );
        write('src/extensions/config.json', JSON.stringify(config));
        write('src/extensions/retail/index.ts', 'export const extension = true;\n');
        trimCommerceBackend(directory, 'b2b');
        await trimExtensions(directory, {}, config);
        expect(fs.readFileSync(root, 'utf8')).toBe('export const shared = true;\n');
        expect(fs.existsSync(path.join(directory, 'src/extensions/retail'))).toBe(false);
        expect(JSON.parse(fs.readFileSync(path.join(directory, 'src/extensions/config.json'), 'utf8'))).toEqual({
            extensions: {},
        });
    });
});
