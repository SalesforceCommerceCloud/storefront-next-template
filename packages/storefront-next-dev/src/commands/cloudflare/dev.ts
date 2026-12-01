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

import { Command, Flags } from '@oclif/core';
import { resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { loadProjectConfig } from '../../server/config';
import { printServerInfo, printServerConfig, printShutdownMessage } from '../../utils/logger';

/**
 * `sfnext cloudflare dev` — run the storefront on a local Cloudflare runtime
 * via Vite + the Cloudflare Vite plugin.
 *
 * Mirrors `sfnext dev`'s shape:
 *   1. Stamp `RUNTIME_TARGET=cloudflare` so `storefrontNext()` composes the
 *      Cloudflare plugin set without the customer touching their config.
 *   2. Run Vite in-process (not a child spawn). The Cloudflare plugin
 *      drives the local Cloudflare emulator itself; the plugin set's
 *      `loadWorkerConfig` resolves the Cloudflare runtime config in-memory.
 *   3. Print the same banner / environment block `sfnext dev` shows.
 */
export default class Dev extends Command {
    static description = 'Start the local Cloudflare dev server.';

    static examples = [
        '<%= config.bin %> cloudflare dev',
        '<%= config.bin %> cloudflare dev --port 5174',
        '<%= config.bin %> cloudflare dev --host',
    ];

    static flags = {
        'project-directory': Flags.string({
            char: 'd',
            description: 'Project directory (defaults to cwd).',
            default: process.cwd(),
        }),
        port: Flags.integer({
            char: 'p',
            description: 'Port number (default: 5173).',
        }),
        host: Flags.boolean({
            description: 'Listen on all interfaces (`0.0.0.0`) so devices on the LAN can connect.',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(Dev);

        const projectDir = resolve(flags['project-directory']);
        const port = flags.port ?? 5173;
        const startTime = Date.now();

        // Cloudflare runtime needs the env var BEFORE Vite loads `vite.config.ts`
        // — the dispatcher in `storefrontNext()` reads it at config time.
        process.env.RUNTIME_TARGET = 'cloudflare';
        process.env.NODE_ENV = process.env.NODE_ENV ?? 'development';

        const config = await loadProjectConfig(projectDir);

        // The Cloudflare plugin runs the local Cloudflare emulator and intercepts requests
        // itself, so we leave Vite in its default (non-middleware) mode.
        const server = await createViteServer({
            root: projectDir,
            server: {
                port,
                ...(flags.host && { host: true }),
            },
        });

        await server.listen();

        printServerInfo('development', port, startTime, projectDir);
        // Cloudflare runtime: SCAPI flows through `env.EDGE.fetchScapi` (prod) or
        // `LocalCloudflarePlatformContext.fetchScapi` (dev — direct HTTPS).
        const cacheEnabled =
            process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE === 'true' || process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE === '1';
        printServerConfig({
            mode: 'development',
            port,
            enableStaticServing: false,
            enableCompression: false,
            shortCode: config.commerce.api.shortCode,
            organizationId: config.commerce.api.organizationId,
            clientId: config.commerce.api.clientId,
            localCacheEnabled: cacheEnabled,
        });

        ['SIGTERM', 'SIGINT'].forEach((signal) => {
            process.once(signal, () => {
                printShutdownMessage();
                void server.close().then(() => process.exit(0));
            });
        });
    }
}
