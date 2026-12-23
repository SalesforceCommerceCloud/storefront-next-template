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
// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extensionRoutes } from './flat-routes';

/**
 * Runs `extensionRoutes()` against real project folders with the real `@react-router/fs-routes`, in the two places a
 * project lives: a customer project (app directory `src`) and this monorepo's template (app directory
 * `src/verticals/minimal`). The working directory is the package directory in both, never the project root.
 */
describe('extensionRoutes (real file system)', () => {
    let projectDirectory: string;
    const appDirectoryGlobal = globalThis as { __reactRouterAppDirectory?: string };

    const write = async (file: string, content: string) => {
        await fs.mkdir(path.dirname(path.join(projectDirectory, file)), { recursive: true });
        await fs.writeFile(path.join(projectDirectory, file), content);
    };

    /** Separate GraphQL and session extensions, a hidden explorer, a nested login and an unregistered extension. */
    const writeExtensions = async () => {
        const routes = 'src/extensions/graphql-transport-http/routes';
        for (const file of ['api.graphql.ts', 'api.graphql.test.ts', 'api.graphiql.ts']) {
            await write(`${routes}/${file}`, 'export const loader = () => null;\n');
        }
        await write('src/extensions/auth-sessions/routes/api.v1.sessions.ts', 'export const loader = () => null;\n');
        await write(
            'src/extensions/auth-sessions/routes/api.v1.sessions.login.ts',
            'export const loader = () => null;\n'
        );
        await write(
            'src/extensions/graphql-transport-http/route-config.ts',
            "export default { ignoredRouteFiles: ['**/api.graphiql.ts'] };\n"
        );
        await write('src/extensions/other/routes/api.other.ts', 'export const loader = () => null;\n');
    };
    const registry = JSON.stringify({
        extensions: {
            SFDC_EXT_GRAPHQL_TRANSPORT_HTTP: { folder: 'graphql-transport-http' },
            SFDC_EXT_AUTH_SESSIONS: { folder: 'auth-sessions' },
        },
    });

    // `mergeRoutes` strips the extension prefix from the ids of top-level routes only; nested routes keep their full id.
    const flatten = (routes: RouteConfigEntry[], parent = ''): { id?: string; file: string; path: string }[] =>
        routes.flatMap((entry) => [
            { id: entry.id, file: entry.file, path: [parent, entry.path].filter(Boolean).join('/') },
            ...flatten(entry.children ?? [], [parent, entry.path].filter(Boolean).join('/')),
        ]);

    beforeEach(async () => {
        projectDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'extension-routes-'));
    });

    afterEach(async () => {
        delete appDirectoryGlobal.__reactRouterAppDirectory;
        await fs.rm(projectDirectory, { recursive: true, force: true });
    });

    it('serves the routes of the registered extensions in a customer project', async () => {
        await writeExtensions();
        await write('src/extensions/config.json', registry);
        await write('src/root.tsx', 'export default function Root() { return null; }\n');
        appDirectoryGlobal.__reactRouterAppDirectory = path.join(projectDirectory, 'src');

        const routes = flatten(await extensionRoutes());

        expect(routes).toEqual([
            {
                id: 'routes/api.graphql',
                file: 'extensions/graphql-transport-http/routes/api.graphql.ts',
                path: 'api/graphql',
            },
            {
                id: 'routes/api.v1.sessions',
                file: 'extensions/auth-sessions/routes/api.v1.sessions.ts',
                path: 'api/v1/sessions',
            },
            {
                id: 'extensions/auth-sessions/routes/api.v1.sessions.login',
                file: 'extensions/auth-sessions/routes/api.v1.sessions.login.ts',
                path: 'api/v1/sessions/login',
            },
        ]);
    });

    it('serves the same routes when the vertical runs from source inside the monorepo', async () => {
        await writeExtensions();
        await write('src/verticals/minimal/extensions/config.json', registry);
        await write('src/verticals/minimal/root.tsx', 'export default function Root() { return null; }\n');
        appDirectoryGlobal.__reactRouterAppDirectory = path.join(projectDirectory, 'src', 'verticals', 'minimal');

        const routes = flatten(await extensionRoutes());

        expect(routes).toEqual([
            {
                id: 'routes/api.graphql',
                file: '../../extensions/graphql-transport-http/routes/api.graphql.ts',
                path: 'api/graphql',
            },
            {
                id: 'routes/api.v1.sessions',
                file: '../../extensions/auth-sessions/routes/api.v1.sessions.ts',
                path: 'api/v1/sessions',
            },
            {
                id: '../../extensions/auth-sessions/routes/api.v1.sessions.login',
                file: '../../extensions/auth-sessions/routes/api.v1.sessions.login.ts',
                path: 'api/v1/sessions/login',
            },
        ]);
    });

    it('has no routes when no extension is registered', async () => {
        await writeExtensions();
        await write('src/extensions/config.json', JSON.stringify({ extensions: {} }));
        await write('src/root.tsx', 'export default function Root() { return null; }\n');
        appDirectoryGlobal.__reactRouterAppDirectory = path.join(projectDirectory, 'src');

        expect(await extensionRoutes()).toEqual([]);
    });
});
