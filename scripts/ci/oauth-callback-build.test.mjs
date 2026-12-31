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

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build, createServer } from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const registry = resolve(root, 'src/extensions/graphql-transport-http/lib/oauth/client-registry.server.ts');

// Keep the registry real; isolate configuration and unrelated CIMD network dependencies.
function registryDependencies() {
    const modules = {
        '@salesforce/storefront-next-runtime/config': 'export const getConfig = context => context;',
        '@/lib/origin': 'export const getAppOrigin = () => "https://shop.example.com";',
        '@/lib/logger.server': 'export const getLogger = () => ({ warn: () => {} });',
        '@/extensions/graphql-transport-http/lib/oauth/cimd.server':
            'export const fetchCimdClient = async () => undefined;',
    };
    return {
        name: 'oauth-registry-test-dependencies',
        enforce: 'pre',
        resolveId(id) {
            if (Object.hasOwn(modules, id)) return `\0${id}`;
        },
        load(id) {
            return modules[id.slice(1)];
        },
    };
}

function verifyRegistry(module, demoAllowed) {
    const settings = module.getOAuthSettings({
        security: {
            oauth: {
                enabled: true,
                schemePrefixes: ['sfcc', 'com.example'],
                clients: [
                    { clientId: 'demo', redirectUris: ['sfcc://oauth/callback'] },
                    { clientId: 'app', redirectUris: ['com.example.app://oauth/callback', 'https://example.com/cb'] },
                    { clientId: 'cli', allowLoopback: true, redirectUris: ['http://127.0.0.1/cb'] },
                    { clientId: 'agent', kind: 'agent', redirectUris: ['http://localhost/cb'] },
                ],
            },
        },
    });
    assert.equal(Boolean(module.findClient(settings.clients, 'demo')), demoAllowed);
    assert.equal(module.isAcceptableRedirectUri('sfcc://oauth/callback'), false);
    assert.deepEqual(module.findClient(settings.clients, 'app').redirectUris, [
        'com.example.app://oauth/callback',
        'https://example.com/cb',
    ]);
    assert.deepEqual(module.findClient(settings.clients, 'cli').redirectUris, ['http://127.0.0.1/cb']);
    assert.deepEqual(module.findClient(settings.clients, 'agent').redirectUris, ['http://localhost/cb']);
    const client = module.findClient(settings.clients, 'app');
    assert.equal(module.isRegisteredRedirectUri(client, 'com.example.app://oauth/callback'), true);
    assert.equal(module.isRegisteredRedirectUri(client, 'com.example.app://oauth/other'), false);
}

test('a Vite build with NODE_ENV=development still rejects the demo callback', async () => {
    const original = process.env.NODE_ENV;
    try {
        process.env.NODE_ENV = 'development';
        const result = await build({
            root,
            configFile: false,
            envFile: false,
            plugins: [registryDependencies()],
            logLevel: 'error',
            build: { ssr: registry, write: false, minify: false },
        });
        const chunk = result.output.find((output) => output.type === 'chunk' && output.isEntry);
        const built = await import(`data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`);
        verifyRegistry(built, false);
    } finally {
        if (original === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = original;
    }
});

test('Vite development admits the registered demo callback; production artifacts reject it regardless of runtime NODE_ENV', async () => {
    const original = process.env.NODE_ENV;
    let server;
    try {
        process.env.NODE_ENV = 'development';
        server = await createServer({
            root,
            configFile: false,
            envFile: false,
            plugins: [registryDependencies()],
            define: { 'import.meta.env.SFNEXT_DEV_SERVER': 'true' },
            server: { middlewareMode: true, watch: null, ws: false },
            optimizeDeps: { noDiscovery: true, include: [] },
        });
        const development = await server.ssrLoadModule(registry);
        verifyRegistry(development, true);
        await server.close();
        server = undefined;

        process.env.NODE_ENV = 'production';
        const result = await build({
            root,
            configFile: false,
            envFile: false,
            plugins: [registryDependencies()],
            logLevel: 'error',
            build: { ssr: registry, write: false, minify: false },
        });
        const chunk = result.output.find((output) => output.type === 'chunk' && output.isEntry);
        assert.ok(chunk, 'Vite must emit a server entry');
        const production = await import(`data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`);
        for (const runtime of ['production', 'development', 'test', 'unexpected', undefined]) {
            if (runtime === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = runtime;
            verifyRegistry(production, false);
        }
    } finally {
        await server?.close();
        if (original === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = original;
    }
});
