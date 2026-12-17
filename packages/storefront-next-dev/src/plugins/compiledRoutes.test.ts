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
import { createLogger, createServer, isRunnableDevEnvironment, normalizePath, type ViteDevServer } from 'vite';
import { reactRouter } from '@react-router/dev/vite';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { compiledRoutesPlugin } from './compiledRoutes';

let server: ViteDevServer | undefined;
let root: string | undefined;
afterEach(async () => {
    await server?.close();
    server = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
});

async function start(
    environmentApi = false,
    serverBundles: false | 'single' | 'split' = false,
    initiallyDocument = false,
    dependencyScan = false
) {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'compiled-routes-')));
    symlinkSync(join(dirname(fileURLToPath(import.meta.url)), '../../node_modules'), join(root, 'node_modules'), 'dir');
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'vite.config.ts'), 'export default {};');
    writeFileSync(
        join(root, 'react-router.config.ts'),
        `export default { future: { v8_viteEnvironmentApi: ${environmentApi} },
            ${serverBundles === 'single' ? 'serverBundles: () => "one",' : ''}
            ${serverBundles === 'split' ? 'serverBundles: ({ branch }) => branch[branch.length - 1].id === "resource" ? "api" : "web",' : ''} };`
    );
    writeFileSync(join(root, 'app/root.tsx'), 'export default function Root() { return null; }');
    writeFileSync(
        join(root, 'app/entry.server.tsx'),
        'export default function handleRequest() { return new Response("ok"); }'
    );
    writeFileSync(join(root, 'app/entry.client.tsx'), 'import "react";');
    writeFileSync(
        join(root, 'app/routes.ts'),
        'export default [{id:"document", path:"page", file:"page.tsx"}, {id:"resource", path:"resource", file:"resource.ts"}, {id:"error", path:"error", file:"error.tsx"}];'
    );
    writeFileSync(join(root, 'app/page.tsx'), 'export { default } from "./component";');
    writeFileSync(
        join(root, 'app/component.tsx'),
        'throw new Error("Route modules must not execute"); export default function Page() { return null; }'
    );
    writeFileSync(
        join(root, 'app/resource.ts'),
        `export function loader() { return "resource"; } ${initiallyDocument ? 'export default function Resource() { return null; }' : ''}`
    );
    writeFileSync(join(root, 'app/error.tsx'), 'export function ErrorBoundary() { return null; }');
    if (dependencyScan) {
        writeFileSync(
            join(root, 'app/recovery.server.ts'),
            'import manifest from "virtual:storefront-next/compiled-routes"; export const recover = () => manifest.routes;'
        );
        writeFileSync(
            join(root, 'app/resource.ts'),
            'import { recover } from "./recovery.server"; export function loader() { return recover(); }'
        );
    }
    server = await createServer({
        root,
        configFile: join(root, 'vite.config.ts'),
        plugins: [reactRouter(), compiledRoutesPlugin()],
        server: { middlewareMode: true },
        optimizeDeps: dependencyScan
            ? { force: true, entries: ['./app/entry.client.tsx', './app/resource.ts'], holdUntilCrawlEnd: false }
            : { noDiscovery: true },
        logLevel: 'silent',
    });
    return server;
}

describe('compiled routes SDK virtual module', () => {
    it.each([
        false,
        true,
    ])('scans loader dependencies without exposing server metadata (Environment API: %s)', async (environmentApi) => {
        const vite = await start(environmentApi, false, false, true);
        const optimizer = vite.environments.client.depsOptimizer;
        if (!optimizer) throw new Error('Missing client dependency optimizer');
        const errors = vi.spyOn(vite.config.logger, 'error');
        await optimizer.init();
        await optimizer.scanProcessing;
        expect(errors).not.toHaveBeenCalled();
        await expect.poll(() => Object.keys(optimizer.metadata.optimized), { timeout: 10000 }).toContain('react');
        expect(Object.keys(optimizer.metadata.optimized)).not.toContain('virtual:storefront-next/compiled-routes');
        const route = await vite.transformRequest(join(vite.config.root, 'app/resource.ts'));
        expect(route?.code).toBeDefined();
        expect(route?.code).not.toContain('recovery.server');
        await expect(
            vite.environments.client.pluginContainer.resolveId('virtual:storefront-next/compiled-routes')
        ).rejects.toThrow('server-only');
        expect((await vite.ssrLoadModule(join(vite.config.root, 'app/resource.ts'))).loader().resource).toMatchObject({
            path: 'resource',
            isDocument: false,
        });
    }, 30000);

    it.each([
        { environmentApi: false, initiallyDocument: false },
        { environmentApi: false, initiallyDocument: true },
        { environmentApi: true, initiallyDocument: false },
        { environmentApi: true, initiallyDocument: true },
    ])('refreshes default-export metadata ($environmentApi, initially document: $initiallyDocument)', async ({
        environmentApi,
        initiallyDocument,
    }) => {
        const vite = await start(environmentApi, false, initiallyDocument);
        if (!root) throw new Error('Missing fixture root');
        const resourceFile = join(root, 'app/resource.ts');
        const resourceSource = 'export function loader() { return "resource"; }';
        const documentSource = `${resourceSource} export default function Resource() { return null; }`;
        const load = () => {
            if (!environmentApi) return vite.ssrLoadModule('virtual:storefront-next/compiled-routes');
            const environment = vite.environments.ssr;
            if (!isRunnableDevEnvironment(environment)) throw new Error('Missing runnable SSR environment');
            return environment.runner.import('virtual:storefront-next/compiled-routes');
        };
        const first = (await load()).default;
        expect(first.routes.root).toEqual({ id: 'root', path: '', isDocument: true });
        expect(first.routes.document).toMatchObject({ parentId: 'root', path: 'page', isDocument: true });
        expect(first.routes.resource.isDocument).toBe(initiallyDocument);
        expect(first.routes.error.isDocument).toBe(true);
        expect(first.routes.document).not.toHaveProperty('hasDefaultExport');
        // The file watcher can drop a write that lands right after the previous one. The first attempt
        // writes the exact source (a single edit must be enough); only retries append a comment so
        // they register as a new change. The comment never alters an export, so only
        // hasDefaultExport changes, which is the one flag RR's own HMR comparison omits.
        const rewriteUntilDocumentIs = async (source: string, expectedIsDocument: boolean) => {
            let attempt = 0;
            await expect
                .poll(
                    async () => {
                        writeFileSync(resourceFile, attempt === 0 ? source : `${source} // retry ${attempt}`);
                        attempt++;
                        return (await load()).default.routes.resource.isDocument;
                    },
                    { timeout: 10000, interval: 500 }
                )
                .toBe(expectedIsDocument);
        };
        await rewriteUntilDocumentIs(initiallyDocument ? resourceSource : documentSource, !initiallyDocument);
        const second = (await load()).default;
        expect(second).not.toBe(first);
        expect(first.routes.resource.isDocument).toBe(initiallyDocument);
        await rewriteUntilDocumentIs(initiallyDocument ? documentSource : resourceSource, initiallyDocument);
        expect((await load()).default).not.toBe(second);
        expect(second.routes.resource.isDocument).toBe(!initiallyDocument);
    }, 30000);

    it('builds the adapter in a real React Router production server without a server-build cycle', async () => {
        const vite = await start(true, false, false, true);
        await vite.close();
        server = undefined;
        if (!root) throw new Error('Missing fixture root');
        writeFileSync(join(root, 'app/component.tsx'), 'export default function Page() { return null; }');
        writeFileSync(
            join(root, 'app/entry.server.tsx'),
            'import manifest from "virtual:storefront-next/compiled-routes"; export default function handleRequest() { return Response.json(manifest); }'
        );
        writeFileSync(
            join(root, 'vite.config.ts'),
            `import { reactRouter } from '@react-router/dev/vite';
             import { compiledRoutesPlugin } from ${JSON.stringify(fileURLToPath(new URL('./compiledRoutes.ts', import.meta.url)))};
             export default { plugins: [reactRouter(), compiledRoutesPlugin()] };`
        );
        const require = createRequire(import.meta.url);
        const cli = join(dirname(require.resolve('@react-router/dev/package.json')), 'bin.js');
        const result = spawnSync(process.execPath, [cli, 'build'], { cwd: root, encoding: 'utf8', timeout: 30000 });
        expect(result.status, result.stdout + result.stderr).toBe(0);
        const build = await import(/* @vite-ignore */ pathToFileURL(join(root, 'build/server/index.js')).href);
        const response = build.entry.module.default();
        expect((await response.json()).routes.resource.isDocument).toBe(false);

        writeFileSync(
            join(root, 'app/component.tsx'),
            'import manifest from "virtual:storefront-next/compiled-routes"; export default function Page() { return manifest.routes.root.id; }'
        );
        const invalid = spawnSync(process.execPath, [cli, 'build'], { cwd: root, encoding: 'utf8', timeout: 30000 });
        expect(invalid.status).not.toBe(0);
        expect(invalid.stdout + invalid.stderr).toContain('virtual:storefront-next/compiled-routes is server-only');
    }, 45000);

    it.each([false, true])('accepts a single server bundle (Environment API: %s)', async (environmentApi) => {
        const vite = await start(environmentApi, 'single');
        expect(
            await vite.environments.ssr.pluginContainer.resolveId('virtual:storefront-next/compiled-routes')
        ).toBeTruthy();
    }, 30000);

    it.each([false, true])('rejects serverBundles that split routes (Environment API: %s)', async (environmentApi) => {
        const vite = await start(environmentApi, 'split');
        // Plugin users who never import the adapter can start and load server modules.
        expect((await vite.ssrLoadModule(join(vite.config.root, 'app/resource.ts'))).loader()).toBe('resource');
        await expect(
            vite.environments.ssr.pluginContainer.resolveId('virtual:storefront-next/compiled-routes')
        ).rejects.toThrow('multiple bundles');
    }, 30000);

    it('rejects client imports and incompatible manifest shapes', async () => {
        const vite = await start();
        await expect(vite.pluginContainer.resolveId('virtual:storefront-next/compiled-routes')).rejects.toThrow(
            'server-only'
        );
        const broken = await createServer({
            configFile: false,
            plugins: [
                compiledRoutesPlugin(),
                {
                    name: 'bad-manifest',
                    resolveId: (id) => (id === 'virtual:react-router/server-manifest' ? '\0bad-manifest' : null),
                    load: (id) => (id === '\0bad-manifest' ? 'export default {routes: {root: {id:"root"}}}' : null),
                },
            ],
            server: { middlewareMode: true },
            logLevel: 'silent',
        });
        try {
            await expect(broken.ssrLoadModule('virtual:storefront-next/compiled-routes')).rejects.toThrow(
                'Unsupported React Router'
            );
        } finally {
            await broken.close();
        }
    }, 30000);

    it('externalizes the id for the client dep-scan but still rejects other client imports', async () => {
        const vite = await start();
        // Vite's dep optimizer scan walks .server modules as raw source in the client environment.
        const scanOptions = { scan: true } as Parameters<typeof vite.pluginContainer.resolveId>[2];
        await expect(
            vite.pluginContainer.resolveId('virtual:storefront-next/compiled-routes', undefined, scanOptions)
        ).resolves.toMatchObject({ id: 'virtual:storefront-next/compiled-routes', external: true });
        await expect(vite.pluginContainer.resolveId('virtual:storefront-next/compiled-routes')).rejects.toThrow(
            'server-only'
        );
    }, 30000);

    it('does not log a server-only error during a real client dep-scan', async () => {
        root = realpathSync.native(mkdtempSync(join(tmpdir(), 'compiled-routes-scan-')));
        writeFileSync(join(root, 'package.json'), '{"type":"module"}');
        writeFileSync(join(root, 'index.html'), '<script type="module" src="/main.js"></script>');
        writeFileSync(join(root, 'main.js'), 'import { manifest } from "./auth.server.js"; console.log(manifest);');
        writeFileSync(
            join(root, 'auth.server.js'),
            'import manifest from "virtual:storefront-next/compiled-routes"; export { manifest };'
        );
        const errors: string[] = [];
        server = await createServer({
            root,
            configFile: false,
            plugins: [compiledRoutesPlugin()],
            server: { middlewareMode: true },
            optimizeDeps: { entries: ['index.html'] },
            customLogger: {
                ...createLogger('silent'),
                error: (msg) => void errors.push(msg),
            },
        });
        await server.environments.client.depsOptimizer?.scanProcessing;
        expect(errors.filter((message) => message.includes('server-only'))).toEqual([]);
    }, 30000);

    it('reloads the server graph only when a route module changes', () => {
        const plugin = compiledRoutesPlugin();
        const configResolved = plugin.configResolved as (config: unknown) => void;
        configResolved({
            __reactRouterPluginContext: {
                reactRouterConfig: { appDirectory: '/app', routes: { home: { file: 'routes/home.tsx' } } },
            },
        });
        const send = vi.fn();
        const invalidateModule = vi.fn();
        const environment = {
            config: { consumer: 'server' },
            hot: { send },
            moduleGraph: { getModuleById: () => ({}), invalidateModule },
        };
        const hotUpdate = plugin.hotUpdate as unknown as (this: unknown, options: { file: string }) => void;
        hotUpdate.call({ environment }, { file: normalizePath(resolve('/app', 'components/button.tsx')) });
        expect(send).not.toHaveBeenCalled();
        hotUpdate.call({ environment }, { file: normalizePath(resolve('/app', 'routes/home.tsx')) });
        expect(send).toHaveBeenCalledWith({ type: 'full-reload' });
    });
});
