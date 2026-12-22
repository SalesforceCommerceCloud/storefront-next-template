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
import { loadConfig } from '@salesforce/storefront-next-runtime/config/load-config';
import { envValidation } from './env-validation';

vi.mock('@salesforce/storefront-next-runtime/config/load-config', () => ({ loadConfig: vi.fn() }));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

async function validate(integrations: string[] | undefined, env: Record<string, string> = {}) {
    vi.stubEnv('SCAPI_PROXY_HOST', undefined);
    vi.mocked(loadConfig).mockResolvedValue({ runtime: { integrations } } as Awaited<ReturnType<typeof loadConfig>>);
    const hook = envValidation(env, 'development').config;
    if (typeof hook !== 'function') throw new Error('Expected development config hook');
    return hook.call({} as ThisParameterType<typeof hook>, {}, { command: 'serve', mode: 'development' });
}

it('does not require a retail short code for the selected native integration', async () => {
    await expect(validate([])).resolves.toBeUndefined();
});

it('retains retail credential validation when integration selection is omitted', async () => {
    await expect(validate(undefined)).rejects.toThrow('Missing required Commerce API short code');
});

it('permits a configured retail short code', async () => {
    await expect(validate(['scapi'], { PUBLIC__app__commerce__api__shortCode: 'retail' })).resolves.toBeUndefined();
});
