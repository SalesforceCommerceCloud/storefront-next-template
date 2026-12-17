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
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockExistsSync = vi.fn();
const mockImportTypescript = vi.fn();

vi.mock('node:fs', () => ({ existsSync: mockExistsSync }));
vi.mock('./ts-import', () => ({ importTypescript: mockImportTypescript }));

const { loadProjectConfig } = await import('./config');

const api = { shortCode: 'config-short-code', organizationId: 'config-org-id', clientId: 'config-client-id' };
const ids = async () => (await loadProjectConfig('/test/project')).integrations.map((i) => i.id);

describe('loadProjectConfig', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockExistsSync.mockReturnValue(true);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('throws when config.server.ts does not exist', async () => {
        mockExistsSync.mockReturnValue(false);
        await expect(loadProjectConfig('/test/project')).rejects.toThrow('config.server.ts not found at');
    });

    it('loads the application-selected entry', async () => {
        vi.stubEnv('SFNEXT_CONFIG_ENTRY', 'config.custom.server.ts');
        mockImportTypescript.mockResolvedValue({ default: { runtime: { integrations: [] }, app: {} } });
        await loadProjectConfig('/test/project');
        expect(mockImportTypescript).toHaveBeenCalledWith(resolve('/test/project', 'config.custom.server.ts'), {
            projectDirectory: '/test/project',
            tsconfigPath: resolve('/test/project', 'tsconfig.json'),
        });
    });

    it('enables the default integrations and returns the app section for projects that declare none', async () => {
        const app = { commerce: { api } };
        mockImportTypescript.mockResolvedValue({ default: { app } });
        await expect(loadProjectConfig('/test/project')).resolves.toMatchObject({ app });
        expect(await ids()).toEqual(['scapi']);
    });

    it('runs the integrations’ checks against the app section', async () => {
        mockImportTypescript.mockResolvedValue({ default: { app: {} } });
        await expect(loadProjectConfig('/test/project')).rejects.toThrow(
            'Invalid config.server.ts: missing app.commerce.api configuration'
        );
    });

    it('checks a config without a default export too', async () => {
        mockImportTypescript.mockResolvedValue({});
        await expect(loadProjectConfig('/test/project')).rejects.toThrow(
            'Invalid config.server.ts: missing app.commerce.api configuration'
        );
    });

    it('runs no checks for a project without integrations, even with a residual proxy host', async () => {
        vi.stubEnv('SCAPI_PROXY_HOST', 'https://unused.example');
        mockImportTypescript.mockResolvedValue({ default: { runtime: { integrations: [] }, app: {} } });
        expect(await ids()).toEqual([]);
    });

    it.each([{ scapi: false }, 'scapi', [1]])('rejects a malformed list %j', async (integrations) => {
        mockImportTypescript.mockResolvedValue({ default: { runtime: { integrations }, app: {} } });
        await expect(loadProjectConfig('/test/project')).rejects.toThrow('runtime.integrations must be a list');
    });

    it('rejects an unknown integration', async () => {
        mockImportTypescript.mockResolvedValue({ default: { runtime: { integrations: ['connect'] }, app: {} } });
        await expect(loadProjectConfig('/test/project')).rejects.toThrow('Unknown integration "connect"');
    });
});
