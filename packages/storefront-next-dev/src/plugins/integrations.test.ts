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
import { afterEach, expect, it, vi } from 'vitest';
import { resolveConfig } from 'vite';
import { integrationsPlugin } from './integrations';
import { loadRuntimeConfig } from '../config';

vi.mock('../config', () => ({ loadRuntimeConfig: vi.fn() }));
afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
});

const resolve = () => resolveConfig({ configFile: false, plugins: [integrationsPlugin()] }, 'serve');

it('does not load config.server.ts when no integration trigger is set', async () => {
    vi.stubEnv('SCAPI_PROXY_HOST', undefined);
    await resolve();
    expect(loadRuntimeConfig).not.toHaveBeenCalled();
});

it('applies nothing for projects without integrations, even with a residual proxy host', async () => {
    vi.stubEnv('SCAPI_PROXY_HOST', 'https://proxy.example.com');
    vi.stubEnv('PUBLIC__app__images__enableDis', undefined);
    vi.mocked(loadRuntimeConfig).mockResolvedValue({ integrations: [] });
    const config = await resolve();
    expect(config.server.proxy).toBeUndefined();
    expect(process.env.PUBLIC__app__images__enableDis).toBeUndefined();
});

it('applies the default integration for projects that declare none', async () => {
    vi.stubEnv('SCAPI_PROXY_HOST', 'https://proxy.example.com');
    vi.stubEnv('PUBLIC__app__images__enableDis', undefined);
    vi.mocked(loadRuntimeConfig).mockResolvedValue(undefined);
    const config = await resolve();
    expect(config.server.proxy?.['/on/demandware.static']).toMatchObject({ target: 'https://proxy.example.com' });
    expect(process.env.PUBLIC__app__images__enableDis).toBe('false');
});
