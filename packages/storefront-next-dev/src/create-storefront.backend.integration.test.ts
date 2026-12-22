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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import prompts from 'prompts';
import { createStorefront } from './create-storefront';

vi.mock('./utils/local-dev-setup', () => ({ prepareForLocalDev: vi.fn() }));
vi.mock('prompts', () => ({ default: vi.fn() }));

describe('create-storefront backend output', () => {
    let directory: string;
    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-create-backend-'));
        vi.clearAllMocks();
    });
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

    it.each([
        'b2c',
        'b2b',
    ] as const)('creates a real %s project with the matching source and extension inventory', async (commerceBackend) => {
        const template = path.join(directory, 'template');
        fs.mkdirSync(path.join(template, 'src/extensions/retail'), { recursive: true });
        fs.writeFileSync(
            path.join(template, 'package.json'),
            JSON.stringify({
                name: 'fixture-store',
                storefrontNext: { templateRelease: 'December 2026', supportedCommerceBackends: ['b2c', 'b2b'] },
            })
        );
        fs.writeFileSync(path.join(template, 'config-meta.json'), JSON.stringify({ configs: [] }));
        fs.writeFileSync(path.join(template, 'pnpm-workspace.yaml'), 'packages: []\n');
        fs.writeFileSync(
            path.join(template, '.env.default'),
            '# Test-owned template; no required environment values.\n'
        );
        fs.writeFileSync(
            path.join(template, 'src/extensions/config.json'),
            JSON.stringify({
                extensions: {
                    RETAIL: { name: 'Retail', description: '', folder: 'retail', dependencies: [] },
                },
            })
        );
        fs.writeFileSync(
            path.join(template, 'src/extensions/retail/index.ts'),
            'export const retailExtension = true;\n'
        );
        fs.writeFileSync(
            path.join(template, 'src/root.ts'),
            [
                'export const shared = true;',
                '// @sfdc-backend-block-start b2c',
                '// @sfdc-extension-block-start RETAIL',
                'export const cart = "retail";',
                '// @sfdc-extension-block-end RETAIL',
                '// @sfdc-backend-block-end b2c',
                '// @sfdc-backend-line b2b',
                'export const cart = "native";',
                '',
            ].join('\n')
        );
        await createStorefront({ name: 'output', outputDir: directory, template, commerceBackend, defaults: true });
        const output = path.join(directory, 'output');
        const root = fs.readFileSync(path.join(output, 'src/root.ts'), 'utf8');
        expect(root).toContain(`cart = "${commerceBackend === 'b2c' ? 'retail' : 'native'}"`);
        expect(root).not.toContain(commerceBackend === 'b2c' ? 'native' : 'retail');
        expect(root).not.toContain('@sfdc-backend');
        expect(fs.existsSync(path.join(output, 'src/extensions/retail'))).toBe(commerceBackend === 'b2c');
        const config = JSON.parse(fs.readFileSync(path.join(output, 'src/extensions/config.json'), 'utf8'));
        expect(Object.keys(config.extensions)).toEqual(commerceBackend === 'b2c' ? ['RETAIL'] : []);
        expect(
            JSON.parse(fs.readFileSync(path.join(output, 'package.json'), 'utf8')).storefrontNext.commerceBackend
        ).toBe(commerceBackend);
        expect(prompts).not.toHaveBeenCalled();
    });
});
