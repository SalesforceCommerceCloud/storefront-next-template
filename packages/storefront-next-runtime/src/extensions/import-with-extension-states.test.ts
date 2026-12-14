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

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createJiti } from 'jiti';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importWithExtensionStates } from './import-with-extension-states';

const CONFIG = [
    'const base = { name: "shop" };',
    '// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR',
    'const storeLocator = true;',
    '// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR',
    'export default { ...base, hasStoreLocator: typeof storeLocator !== "undefined" ? true : false };',
].join('\n');

describe('importWithExtensionStates', () => {
    let project: string;
    const jiti = () => createJiti(import.meta.url, { fsCache: false, moduleCache: false, interopDefault: true });
    // A real jiti whose `evalModule` (the path a trimmed source takes) is observed, not replaced.
    const observedJiti = () => {
        const instance = jiti();
        return { instance, evalModule: vi.spyOn(instance, 'evalModule') };
    };
    const configFile = () => path.join(project, 'config.server.ts');
    const registry = (extensions: Record<string, unknown>) =>
        fs.writeFile(path.join(project, 'src', 'extensions', 'config.json'), JSON.stringify({ extensions }));

    beforeEach(async () => {
        // Under Vitest the registry reader reads every extension as enabled; these tests need the real states.
        vi.stubEnv('VITEST', '');
        project = await fs.mkdtemp(path.join(os.tmpdir(), 'ext-import-'));
        await fs.mkdir(path.join(project, 'src', 'extensions'), { recursive: true });
        await fs.writeFile(configFile(), CONFIG);
    });
    afterEach(async () => {
        vi.unstubAllEnvs();
        await fs.rm(project, { recursive: true, force: true });
    });

    it('imports the file as is when the project has no extension registry', async () => {
        const { instance, evalModule } = observedJiti();
        const mod = (await importWithExtensionStates(instance, configFile(), project)) as { default: unknown };
        expect(mod.default).toEqual({ name: 'shop', hasStoreLocator: true });
        expect(evalModule).not.toHaveBeenCalled();
    });

    it('imports the file as is when every extension is enabled', async () => {
        await registry({ SFDC_EXT_STORE_LOCATOR: { folder: 'store-locator' } });
        const { instance, evalModule } = observedJiti();
        const mod = (await importWithExtensionStates(instance, configFile(), project)) as { default: unknown };
        expect(mod.default).toEqual({ name: 'shop', hasStoreLocator: true });
        expect(evalModule).not.toHaveBeenCalled();
    });

    it('leaves out the marked code of a disabled extension', async () => {
        await registry({ SFDC_EXT_STORE_LOCATOR: { folder: 'store-locator', enabled: false } });
        const { instance, evalModule } = observedJiti();
        const mod = (await importWithExtensionStates(instance, configFile(), project)) as { default: unknown };
        expect(mod.default).toEqual({ name: 'shop', hasStoreLocator: false });
        expect(evalModule).toHaveBeenCalledOnce();
    });

    it('derives the state of an extension without `enabled` from `defaultOn`', async () => {
        await registry({ SFDC_EXT_STORE_LOCATOR: { folder: 'store-locator', defaultOn: false } });
        const mod = (await importWithExtensionStates(jiti(), configFile(), project)) as { default: unknown };
        expect(mod.default).toEqual({ name: 'shop', hasStoreLocator: false });
    });

    it('imports a file without extension markers through the plain import even when an extension is disabled', async () => {
        await registry({ SFDC_EXT_STORE_LOCATOR: { folder: 'store-locator', enabled: false } });
        const plain = path.join(project, 'plain.ts');
        await fs.writeFile(plain, 'export default 1;');
        const { instance, evalModule } = observedJiti();
        const mod = (await importWithExtensionStates(instance, plain, project)) as { default: unknown };
        expect(mod.default).toBe(1);
        expect(evalModule).not.toHaveBeenCalled();
    });

    it('resolves relative imports of a trimmed file from its own directory', async () => {
        await registry({ SFDC_EXT_STORE_LOCATOR: { folder: 'store-locator', enabled: false } });
        await fs.writeFile(path.join(project, 'helper.ts'), 'export const helper = 7;');
        await fs.writeFile(
            configFile(),
            [
                'import { helper } from "./helper";',
                '// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR',
                'const gone = 1;',
                'export default { helper };',
            ].join('\n')
        );
        const mod = (await importWithExtensionStates(jiti(), configFile(), project)) as { default: unknown };
        expect(mod.default).toEqual({ helper: 7 });
    });

    it('throws for a file that belongs to a disabled extension', async () => {
        await registry({ SFDC_EXT_STORE_LOCATOR: { folder: 'store-locator', enabled: false } });
        await fs.writeFile(configFile(), '// @sfdc-extension-file SFDC_EXT_STORE_LOCATOR\nexport default 1;');
        await expect(importWithExtensionStates(jiti(), configFile(), project)).rejects.toThrow(
            /belongs to the disabled extension SFDC_EXT_STORE_LOCATOR/
        );
    });

    it('throws when the registry is invalid', async () => {
        await fs.writeFile(path.join(project, 'src', 'extensions', 'config.json'), '{');
        await expect(importWithExtensionStates(jiti(), configFile(), project)).rejects.toThrow(
            /Invalid .*config\.json/
        );
    });
});
