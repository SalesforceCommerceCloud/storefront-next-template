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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scapiIntegration } from './scapi';

const api = { shortCode: 'sc', organizationId: 'org', clientId: 'client' };
const validate = (context: Parameters<NonNullable<typeof scapiIntegration.validate>>[0]) =>
    scapiIntegration.validate?.(context);

afterEach(() => vi.unstubAllEnvs());

describe('scapi integration: validate from the environment (Managed Runtime)', () => {
    const env = {
        PUBLIC__app__commerce__api__shortCode: 'sc',
        PUBLIC__app__commerce__api__organizationId: 'org',
        PUBLIC__app__commerce__api__clientId: 'client',
    };

    it('accepts complete settings', () => {
        expect(() => validate({ env })).not.toThrow();
    });

    it('does not require the short code with a proxy host', () => {
        expect(() =>
            validate({
                env: { ...env, PUBLIC__app__commerce__api__shortCode: undefined, SCAPI_PROXY_HOST: 'http://scw' },
            })
        ).not.toThrow();
    });

    it.each([
        ['PUBLIC__app__commerce__api__shortCode'],
        ['PUBLIC__app__commerce__api__organizationId'],
        ['PUBLIC__app__commerce__api__clientId'],
    ])('names a missing %s', (name) => {
        expect(() => validate({ env: { ...env, [name]: undefined } })).toThrow(`Missing ${name} environment variable`);
    });
});

describe('scapi integration: validate from config.server.ts (dev, preview)', () => {
    it('accepts complete settings', () => {
        expect(() => validate({ env: {}, app: { commerce: { api } } })).not.toThrow();
    });

    it('reports a config without commerce.api', () => {
        expect(() => validate({ env: {}, app: {} })).toThrow(
            'Invalid config.server.ts: missing app.commerce.api configuration'
        );
    });

    it('does not require the short code with a proxy host', () => {
        expect(() =>
            validate({ env: { SCAPI_PROXY_HOST: 'http://scw' }, app: { commerce: { api: { ...api, shortCode: '' } } } })
        ).not.toThrow();
    });

    it.each(['shortCode', 'organizationId', 'clientId'])('names a missing %s', (field) => {
        expect(() => validate({ env: {}, app: { commerce: { api: { ...api, [field]: undefined } } } })).toThrow(
            `Missing ${field} in config.server.ts commerce.api configuration`
        );
    });
});

describe('scapi integration: serverInfo', () => {
    it('lists the commerce API settings', () => {
        expect(scapiIntegration.serverInfo?.({ env: {}, app: { commerce: { api } } })).toEqual([
            ['Short Code', 'sc'],
            ['Organization ID', 'org'],
            ['Client ID', 'client'],
        ]);
    });

    it('prints nothing without a short code, as before', () => {
        expect(
            scapiIntegration.serverInfo?.({ env: {}, app: { commerce: { api: { ...api, shortCode: '' } } } })
        ).toEqual([]);
    });
});

describe('scapi integration: configureVite (workspace mode)', () => {
    it('does nothing without a proxy host', () => {
        vi.stubEnv('SCAPI_PROXY_HOST', undefined);
        expect(scapiIntegration.configureVite?.({}, { command: 'serve', mode: 'development' })).toBeUndefined();
    });

    it('proxies image paths and turns DIS off in development', () => {
        vi.stubEnv('SCAPI_PROXY_HOST', 'https://proxy.example.com');
        vi.stubEnv('PUBLIC__app__images__enableDis', undefined);
        const config = scapiIntegration.configureVite?.({}, { command: 'serve', mode: 'development' });
        expect(config?.server?.proxy?.['/on/demandware.static']).toMatchObject({ target: 'https://proxy.example.com' });
        expect(process.env.PUBLIC__app__images__enableDis).toBe('false');
    });

    it('prefers JWEB_TARGET for image paths', () => {
        vi.stubEnv('SCAPI_PROXY_HOST', 'https://proxy.example.com');
        vi.stubEnv('JWEB_TARGET', 'https://jweb.example.com');
        const config = scapiIntegration.configureVite?.({}, { command: 'serve', mode: 'development' });
        expect(config?.server?.proxy?.['/dw/image']).toMatchObject({ target: 'https://jweb.example.com' });
    });

    it('only turns DIS off outside development', () => {
        vi.stubEnv('SCAPI_PROXY_HOST', 'https://proxy.example.com');
        vi.stubEnv('PUBLIC__app__images__enableDis', undefined);
        expect(scapiIntegration.configureVite?.({}, { command: 'build', mode: 'production' })).toBeUndefined();
        expect(process.env.PUBLIC__app__images__enableDis).toBe('false');
    });

    it('declares the proxy host as its trigger', () => {
        expect(scapiIntegration.configureViteWhen).toEqual(['SCAPI_PROXY_HOST']);
    });
});
