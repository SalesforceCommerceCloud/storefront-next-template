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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../logger';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { request as httpRequest, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerBuild } from 'react-router';
import {
    createRootPublicFilesMiddleware,
    resolveClientBuildDir,
    ROOT_PUBLIC_FILE_CACHE_CONTROL,
    type RootPublicFilesOptions,
} from './root-public-files';

const ROBOTS = 'User-agent: *\nAllow: /\n';
const VERIFICATION = 'google-site-verification: google1234.html';

const buildWithRoutes = (
    routes: Record<string, { path?: string; parentId?: string; caseSensitive?: boolean }>
): ServerBuild =>
    ({
        routes: Object.fromEntries(Object.entries(routes).map(([id, route]) => [id, { id, ...route }])),
    }) as unknown as ServerBuild;

describe('root public files middleware', () => {
    let projectDirectory: string;
    let server: Server | undefined;
    let port = 0;
    let tmpRoot: string;

    const writeClientFiles = (clientDir = 'build/client') => {
        const dir = join(projectDirectory, clientDir);
        mkdirSync(join(dir, 'assets'), { recursive: true });
        writeFileSync(join(dir, 'robots.txt'), ROBOTS);
        writeFileSync(join(dir, 'google1234.html'), VERIFICATION);
        writeFileSync(join(dir, '.env'), 'SECRET=1');
        writeFileSync(join(dir, 'assets', 'entry.js'), 'console.log(1)');
    };

    /** Start an app with the middleware followed by a catch-all that mimics the SSR handler. */
    const start = async (options: Partial<RootPublicFilesOptions> = {}) => {
        const app = express();
        const middleware = createRootPublicFilesMiddleware({ projectDirectory, ...options });
        if (middleware) {
            app.use(middleware);
        }
        app.all('*splat', (_req, res) => {
            res.status(404).type('html').send('<html>catch-all</html>');
        });
        server = await new Promise<Server>((resolve) => {
            const s = app.listen(0, () => resolve(s));
        });
        port = (server.address() as AddressInfo).port;
        return (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
    };

    /** Send a request line exactly as given (no URL normalization). */
    const rawGet = (rawPath: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
            const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => (body += chunk));
                res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
            });
            req.on('error', reject);
            req.end();
        });

    beforeEach(() => {
        tmpRoot = mkdtempSync(join(tmpdir(), 'sfnext-root-files-'));
        projectDirectory = tmpRoot;
    });

    afterEach(async () => {
        server?.closeAllConnections();
        await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
        server = undefined;
        rmSync(tmpRoot, { recursive: true, force: true });
    });

    describe('lookup', () => {
        it('serves robots.txt at the root before the catch-all', async () => {
            writeClientFiles();
            const request = await start();

            const res = await request('/robots.txt');

            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
            expect(res.headers.get('cache-control')).toBe(ROOT_PUBLIC_FILE_CACHE_CONTROL);
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
            expect(await res.text()).toBe(ROBOTS);
        });

        it('serves a file when the request has a query string', async () => {
            writeClientFiles();
            const request = await start();

            expect((await request('/robots.txt?x=1')).status).toBe(200);
        });

        it('serves files whose names need percent-encoding', async () => {
            writeClientFiles();
            writeFileSync(join(projectDirectory, 'build/client', 'my file é.txt'), 'spaced');
            const request = await start();

            const res = await request('/my%20file%20%C3%A9.txt');

            expect(res.status).toBe(200);
            expect(await res.text()).toBe('spaced');
        });

        it('falls through to the catch-all when a file is replaced by a directory after startup', async () => {
            writeClientFiles();
            const request = await start();
            rmSync(join(projectDirectory, 'build/client/robots.txt'));
            mkdirSync(join(projectDirectory, 'build/client/robots.txt'));

            const res = await request('/robots.txt');

            expect(res.status).toBe(404);
            expect(await res.text()).toBe('<html>catch-all</html>');
        });

        it('serves verification files at the root', async () => {
            writeClientFiles();
            const request = await start();

            const res = await request('/google1234.html');

            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toMatch(/^text\/html/);
            expect(await res.text()).toBe(VERIFICATION);
        });

        it('answers HEAD requests', async () => {
            writeClientFiles();
            const request = await start();

            const res = await request('/robots.txt', { method: 'HEAD' });

            expect(res.status).toBe(200);
            expect(res.headers.get('content-length')).toBe(String(ROBOTS.length));
        });

        it('reads the Managed Runtime bundle layout (bld/client) first', async () => {
            writeClientFiles('bld/client');
            writeClientFiles('build/client');
            writeFileSync(join(projectDirectory, 'bld/client/robots.txt'), 'from bld');

            expect(resolveClientBuildDir(projectDirectory)).toBe(join(projectDirectory, 'bld/client'));
            const request = await start();
            expect(await (await request('/robots.txt')).text()).toBe('from bld');
        });

        it('serves files when the project directory has a dot segment in its path', async () => {
            projectDirectory = join(projectDirectory, '.hidden', 'project');
            writeClientFiles();
            const request = await start();

            const res = await request('/robots.txt');

            expect(res.status).toBe(200);
            expect(await res.text()).toBe(ROBOTS);
        });

        it('falls through to the catch-all when a file is removed after startup', async () => {
            writeClientFiles();
            const request = await start();
            rmSync(join(projectDirectory, 'build/client/robots.txt'));

            const res = await request('/robots.txt');

            expect(res.status).toBe(404);
            expect(await res.text()).toBe('<html>catch-all</html>');
        });

        it.each([
            '_root.data',
            'about.data',
            '__spa-fallback.html',
            'index.html',
            'entry.client.js.map',
        ])('does not serve the framework artifact %s', async (name) => {
            writeClientFiles();
            writeFileSync(join(projectDirectory, 'build/client', name), 'artifact');
            const request = await start();

            expect((await request(`/${name}`)).status).toBe(404);
            expect((await request('/robots.txt')).status).toBe(200);
        });

        it('warns instead of logging info when warnIfMissing is set and there is no client build', () => {
            const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
            const info = vi.spyOn(logger, 'info').mockImplementation(() => {});

            createRootPublicFilesMiddleware({ projectDirectory, warnIfMissing: true });
            expect(warn).toHaveBeenCalledOnce();
            expect(info).not.toHaveBeenCalled();

            createRootPublicFilesMiddleware({ projectDirectory });
            expect(info).toHaveBeenCalledOnce();
            vi.restoreAllMocks();
        });

        it('returns null when there is no client build directory', () => {
            expect(createRootPublicFilesMiddleware({ projectDirectory })).toBeNull();
        });

        it('returns null when the client build has no top-level files', () => {
            mkdirSync(join(projectDirectory, 'build/client/assets'), { recursive: true });
            expect(createRootPublicFilesMiddleware({ projectDirectory })).toBeNull();
        });
    });

    describe('precedence and fall-through', () => {
        it.each([
            ['nested files', '/assets/entry.js'],
            ['dotfiles', '/.env'],
            ['unknown files', '/missing.txt'],
            ['case variants', '/ROBOTS.TXT'],
            ['the root', '/'],
            ['app pages', '/category/womens'],
        ])('passes %s to the catch-all', async (_label, path) => {
            writeClientFiles();
            const request = await start();

            const res = await request(path);

            expect(res.status).toBe(404);
            expect(await res.text()).toBe('<html>catch-all</html>');
        });

        // `fetch` normalizes `..` away, so send these with a raw request line.
        it.each([
            ['dot-dot traversal', '/../build/client/robots.txt'],
            ['encoded dot-dot', '/%2e%2e/robots.txt'],
            ['encoded slash', '/assets%2Fentry.js'],
            ['encoded backslash', '/assets%5Centry.js'],
            ['null byte', '/robots.txt%00'],
            ['double slash', '//robots.txt'],
            ['trailing slash', '/robots.txt/'],
        ])('passes %s to the catch-all', async (_label, rawPath) => {
            writeClientFiles();
            await start();

            const { status, body } = await rawGet(rawPath);

            expect(status).toBe(404);
            expect(body).toBe('<html>catch-all</html>');
        });

        it('does not serve anything for a malformed percent-encoding', async () => {
            writeClientFiles();
            await start();

            // Express itself rejects the malformed path (400) before the catch-all runs.
            const { status } = await rawGet('/%E0%A4%A');

            expect(status).toBeGreaterThanOrEqual(400);
        });

        it('passes non-GET/HEAD methods to the catch-all', async () => {
            writeClientFiles();
            const request = await start();

            const res = await request('/robots.txt', { method: 'POST' });

            expect(res.status).toBe(404);
        });

        it('lets an explicit app route keep a path that matches a file', async () => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '' },
                'routes/robots[.txt]': { path: 'robots.txt', parentId: 'root' },
            });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(404);
            expect((await request('/google1234.html')).status).toBe(200);
        });

        it.each([
            ['a leading-slash route path', { path: '/robots.txt', parentId: 'root' }],
            ['a route under a pathless layout', { path: 'robots.txt', parentId: 'routes/_app' }],
            ['a route behind an optional static segment', { path: 'en?/robots.txt', parentId: 'root' }],
        ])('lets %s own the path', async (_label, route) => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '' },
                'routes/_app': { parentId: 'root' },
                'routes/robots': route,
            });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(404);
            expect((await request('/google1234.html')).status).toBe(200);
        });

        it.each([
            ['an optional static final segment', { path: 'robots.txt?', parentId: 'root' }],
            ['a differently cased path', { path: 'ROBOTS.TXT', parentId: 'root' }],
        ])('lets a route with %s own the path', async (_label, route) => {
            writeClientFiles();
            const build = buildWithRoutes({ root: { path: '' }, 'routes/robots': route });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(404);
            expect((await request('/google1234.html')).status).toBe(200);
        });

        it('keeps serving the file when a case-sensitive route differs only by case', async () => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '' },
                'routes/robots': { path: 'ROBOTS.TXT', parentId: 'root', caseSensitive: true },
            });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(200);
        });

        it('lets an index route that resolves to a file path own it', async () => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '' },
                'routes/robots': { path: 'robots.txt', parentId: 'root' },
                'routes/robots._index': { parentId: 'routes/robots' },
            });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(404);
        });

        it('treats a route behind an optional segment as owning the root path', async () => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '' },
                'routes/robots': { path: ':locale?/robots.txt', parentId: 'root' },
            });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(404);
        });

        it('still serves files when only splat or required dynamic routes could match', async () => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '' },
                'routes/_app': { parentId: 'root' },
                'routes/_app.$': { path: '*', parentId: 'routes/_app' },
                'routes/_app.$slug': { path: ':slug', parentId: 'routes/_app' },
                'routes/prefixed-robots': { path: ':siteId/:localeId/robots.txt', parentId: 'root' },
            });
            const request = await start({ build });

            expect((await request('/robots.txt')).status).toBe(200);
        });
    });

    describe('base path', () => {
        it('serves files at both the root and under the base path', async () => {
            writeClientFiles();
            const request = await start({ basePath: '/shop' });

            expect(await (await request('/robots.txt')).text()).toBe(ROBOTS);
            expect(await (await request('/shop/robots.txt')).text()).toBe(ROBOTS);
        });

        it('lets an app route under the base path keep the file path', async () => {
            writeClientFiles();
            const build = buildWithRoutes({
                root: { path: '/shop' },
                'routes/robots[.txt]': { path: 'robots.txt', parentId: 'root' },
            });
            const request = await start({ build, basePath: '/shop' });

            expect((await request('/shop/robots.txt')).status).toBe(404);
            expect((await request('/robots.txt')).status).toBe(404);
        });
    });
});
