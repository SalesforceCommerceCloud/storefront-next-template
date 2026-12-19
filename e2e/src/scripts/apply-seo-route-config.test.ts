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

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, test } from 'vitest';

const SCRIPT_PATH = resolve(__dirname, 'apply-seo-route-config.ts');
const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe('apply-seo-route-config', () => {
    test.each([
        ["['/resource/**', '/action/**']"],
        ["[\n                '/resource/**',\n                '/action/**',\n            ]"],
    ])('adds a parseable SEO route configuration with excludeRoutes %s', (excludeRoutes) => {
        const templatePath = mkdtempSync(resolve(tmpdir(), 'apply-seo-route-config-'));
        temporaryDirectories.push(templatePath);

        const scriptPath = resolve(templatePath, 'e2e/src/scripts/apply-seo-route-config.ts');
        mkdirSync(dirname(scriptPath), { recursive: true });
        copyFileSync(SCRIPT_PATH, scriptPath);
        const configPath = resolve(templatePath, 'config.server.ts');
        writeFileSync(
            configPath,
            `export default {
    app: {
        url: {
            prefix: '/:siteId/:localeId',
            excludeRoutes: ${excludeRoutes},
        },
    },
};
`
        );

        const result = spawnSync(
            process.execPath,
            ['--import=tsx', scriptPath, 'RefArch-Global', 'products', 'catalog', 'slug-path'],
            {
                encoding: 'utf8',
            }
        );

        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        const config = readFileSync(configPath, 'utf8');
        expect(config).toContain('seoRoutes: {');
        expect(config).toContain('"RefArch-Global": {');
        expect(config).toContain("product: { prefix: 'products' }");
        expect(config).toContain("category: { prefix: 'catalog', mode: 'slug-path' }");

        const parseResult = spawnSync(process.execPath, ['--import=tsx', configPath], { encoding: 'utf8' });
        expect(parseResult.stderr).toBe('');
        expect(parseResult.status).toBe(0);
    });

    test('rejects unsafe prefixes without modifying config', () => {
        const templatePath = mkdtempSync(resolve(tmpdir(), 'apply-seo-route-config-'));
        temporaryDirectories.push(templatePath);

        const scriptPath = resolve(templatePath, 'e2e/src/scripts/apply-seo-route-config.ts');
        mkdirSync(dirname(scriptPath), { recursive: true });
        copyFileSync(SCRIPT_PATH, scriptPath);
        const configPath = resolve(templatePath, 'config.server.ts');
        const config = "product: { prefix: 'p' }, category: { prefix: 'c', mode: 'id-suffix' }\n";
        writeFileSync(configPath, config);

        const result = spawnSync(
            process.execPath,
            ['--import=tsx', scriptPath, 'RefArchGlobal', '../products', 'catalog', 'slug-path'],
            {
                encoding: 'utf8',
            }
        );

        expect(result.status).toBe(1);
        expect(readFileSync(configPath, 'utf8')).toBe(config);
    });
});
