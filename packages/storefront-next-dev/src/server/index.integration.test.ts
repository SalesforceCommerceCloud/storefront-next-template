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
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RequestHandler } from 'express';
import type { ServerBuild } from 'react-router';
import type { ViteDevServer } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from './index';
import { resolveIntegrations } from '../integrations';

// SSR and the Vite runner are test doubles; Express and integration startup configuration are real.
vi.mock('@react-router/express', () => ({
    createRequestHandler: () => ((_req, res) => res.status(404).end()) satisfies RequestHandler,
}));
vi.mock('vite', () => ({ isRunnableDevEnvironment: () => true }));

const servers: Server[] = [];
afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(
        servers.splice(0).map(
            (server) =>
                new Promise<void>((resolve, reject) => {
                    server.closeAllConnections();
                    server.close((error) => (error ? reject(error) : resolve()));
                })
        )
    );
});

async function listen(server: Server): Promise<string> {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('integration startup without the removed legacy proxy', () => {
    it.each([
        ['development', ['scapi']],
        ['development', undefined],
        ['development', []],
        ['preview', ['scapi']],
        ['preview', undefined],
        ['preview', []],
    ] as const)('does not forward legacy proxy requests in %s with integrations %j', async (mode, ids) => {
        const scapi = ids === undefined || ids.length > 0;
        vi.stubEnv('MRT_ENV_BASE_PATH', '');
        vi.stubEnv('SFNEXT_OTEL_ENABLED', 'false');
        vi.stubEnv('PUBLIC__app__commerce__api__shortCode', undefined);
        vi.stubEnv('PUBLIC__app__commerce__api__organizationId', scapi ? 'synthetic-org' : undefined);
        vi.stubEnv('PUBLIC__app__commerce__api__clientId', scapi ? 'synthetic-client' : undefined);
        vi.stubEnv('PUBLIC__app__commerce__api__proxy', '/mobify/proxy/api');
        let forwarded = 0;
        const target = await listen(
            createHttpServer((req, res) => {
                forwarded++;
                const chunks: Buffer[] = [];
                req.on('data', (chunk: Buffer) => chunks.push(chunk));
                req.on('end', () => {
                    res.setHeader('content-type', 'application/json');
                    res.end(
                        JSON.stringify({ path: req.url, method: req.method, body: Buffer.concat(chunks).toString() })
                    );
                });
            })
        );
        vi.stubEnv('SCAPI_PROXY_HOST', target);
        const app = await createServer({
            mode,
            integrations: resolveIntegrations(ids),
            build: {} as ServerBuild,
            vite: {
                middlewares: ((_req, _res, next) => next()) satisfies RequestHandler,
                environments: { ssr: { runner: { import: () => Promise.resolve({}) } } },
            } as unknown as ViteDevServer,
            enableAssetUrlPatching: false,
            enableStaticServing: false,
            enableLogging: false,
            projectDirectory: '/nonexistent-synthetic-project',
        });
        const origin = await listen(createHttpServer(app));
        const response = await fetch(`${origin}/mobify/proxy/api/commerce/cart?currency=USD`, {
            method: 'POST',
            body: '{"quantity":2}',
            headers: { 'content-type': 'application/json' },
        });
        expect(response.status).toBe(404);
        expect(forwarded).toBe(0);
    });

    it('does not forward removed proxy paths beneath a configured base path', async () => {
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        vi.stubEnv('SFNEXT_OTEL_ENABLED', 'false');
        let forwarded = 0;
        const target = await listen(
            createHttpServer((req, res) => {
                forwarded++;
                res.end(req.url);
            })
        );
        vi.stubEnv('PUBLIC__app__commerce__api__organizationId', 'synthetic-org');
        vi.stubEnv('PUBLIC__app__commerce__api__clientId', 'synthetic-client');
        vi.stubEnv('SCAPI_PROXY_HOST', target);
        const app = await createServer({
            mode: 'preview',
            integrations: resolveIntegrations(['scapi']),
            build: {} as ServerBuild,
            enableAssetUrlPatching: false,
            enableStaticServing: false,
            enableLogging: false,
            projectDirectory: '/nonexistent-synthetic-project',
        });
        const origin = await listen(createHttpServer(app));
        const response = await fetch(`${origin}/shop/mobify/proxy/api/products?limit=2`);
        expect(response.status).toBe(404);
        expect((await fetch(`${origin}/shop/mobify/proxy/api-extra/products`)).status).toBe(404);
        expect(forwarded).toBe(0);
    });
});
