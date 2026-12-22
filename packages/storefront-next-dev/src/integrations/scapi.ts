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
import type { UserConfig } from 'vite';
import type { IntegrationContext, PlatformIntegration } from './types';

interface CommerceApi {
    shortCode?: string;
    organizationId?: string;
    clientId?: string;
}

/** The commerce API settings from `config.server.ts` when loaded, otherwise from the environment. */
function commerceApi({ env, app }: IntegrationContext): CommerceApi | undefined {
    if (app !== undefined) return (app as { commerce?: { api?: CommerceApi } } | undefined)?.commerce?.api;
    return {
        shortCode: env.PUBLIC__app__commerce__api__shortCode,
        organizationId: env.PUBLIC__app__commerce__api__organizationId,
        clientId: env.PUBLIC__app__commerce__api__clientId,
    };
}

/**
 * Salesforce Commerce API (SCAPI). The default integration for projects that don't declare `runtime.integrations`.
 *
 * @env PUBLIC__app__commerce__api__shortCode Required unless `SCAPI_PROXY_HOST` is set, e.g. `kv7kzm78`.
 * @env PUBLIC__app__commerce__api__organizationId Required, e.g. `f_ecom_example`.
 * @env PUBLIC__app__commerce__api__clientId Required, e.g. `shopper-client`.
 * @env SCAPI_PROXY_HOST Optional. Base URL of a SCAPI proxy, e.g. `http://scw:25010`. Turns on workspace dev mode:
 *   DIS off, image paths proxied, every source file scanned at startup.
 * @env JWEB_TARGET Optional. Proxy target for `/dw/image` and `/on/demandware.static`; defaults to `SCAPI_PROXY_HOST`,
 *   e.g. `http://jweb:8080`.
 * @env PUBLIC__app__images__enableDis Set to `'false'` in workspace mode unless already set.
 */
export const scapiIntegration: PlatformIntegration = {
    id: 'scapi',

    validate(context) {
        const proxyHost = context.env.SCAPI_PROXY_HOST;
        const api = commerceApi(context);
        if (context.app !== undefined) {
            if (!api) {
                throw new Error(
                    'Invalid config.server.ts: missing app.commerce.api configuration.\n' +
                        'Please ensure your config.server.ts has the commerce API configuration.'
                );
            }
            if (!api.shortCode && !proxyHost) {
                throw new Error('Missing shortCode in config.server.ts commerce.api configuration');
            }
            if (!api.organizationId) {
                throw new Error('Missing organizationId in config.server.ts commerce.api configuration');
            }
            if (!api.clientId) throw new Error('Missing clientId in config.server.ts commerce.api configuration');
            return;
        }
        const missing = (name: string) =>
            new Error(`Missing ${name} environment variable.\nPlease set it in your .env file or environment.`);
        if (!api?.shortCode && !proxyHost) throw missing('PUBLIC__app__commerce__api__shortCode');
        if (!api?.organizationId) throw missing('PUBLIC__app__commerce__api__organizationId');
        if (!api?.clientId) throw missing('PUBLIC__app__commerce__api__clientId');
    },

    serverInfo(context) {
        const api = commerceApi(context);
        if (!api?.shortCode) return [];
        return [
            ['Short Code', api.shortCode],
            ...(api.organizationId ? [['Organization ID', api.organizationId] as [string, string]] : []),
            ...(api.clientId ? [['Client ID', api.clientId] as [string, string]] : []),
        ];
    },

    configureViteWhen: ['SCAPI_PROXY_HOST'],

    configureVite(_config, { mode }): UserConfig | void {
        const scapiProxyHost = process.env.SCAPI_PROXY_HOST;
        if (!scapiProxyHost) return;

        // Workspace JWeb doesn't support DIS, so the template handles all DIS-related
        // behavior based on this single flag. Only set if not already configured.
        process.env.PUBLIC__app__images__enableDis ??= 'false';

        if (mode !== 'development') return;
        const jwebTarget = process.env.JWEB_TARGET;
        return {
            server: {
                // Workspace proxies use dynamic hostnames.
                allowedHosts: true as const,
                proxy: Object.fromEntries(
                    ['/dw/image', '/on/demandware.static'].map((path) => [
                        path,
                        { target: jwebTarget || scapiProxyHost, changeOrigin: true, secure: false },
                    ])
                ),
            },
            optimizeDeps: {
                // Scan all source files at startup so Vite pre-bundles every client dep before serving
                // requests. Lazy per-route discovery invalidates the SSR module cache mid-session and leaves
                // React partially initialized (TypeError: Cannot read properties of null). Tests, stories,
                // snapshots and .d.ts files import Node-only packages, so they are excluded.
                entries: [
                    './src/**/*.{ts,tsx}',
                    '!./src/**/*.{test,spec}.{ts,tsx}',
                    '!./src/**/*.stories.{ts,tsx}',
                    '!./src/**/*-snapshot.tsx',
                    '!./src/**/*.d.ts',
                ],
            },
        };
    },
};
