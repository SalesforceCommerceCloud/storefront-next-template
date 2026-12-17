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
import type { Server as HttpServer } from 'node:http';
import type { HmrOptions } from 'vite';

/**
 * Returns workspace-specific HMR configuration when running behind a workspace proxy.
 *
 * In workspace environments the OAuth2 proxy for the dev server's port is already
 * authenticated, so routing HMR WebSocket through the same HTTP server means it
 * shares the same proxy port and OAuth2 session. A separate port (e.g. port-8000)
 * would require its own OAuth2 login and return a 302 redirect that WebSocket
 * clients cannot follow.
 *
 * It needs the `httpServer` reference created in `dev.ts`.
 *
 * @param httpServer - The Node HTTP server to attach the HMR WebSocket to.
 *
 * Environment variables:
 * - `EXTERNAL_DOMAIN_NAME` — The external hostname for the workspace proxy.
 *    When it does not start with "localhost", workspace proxy mode is assumed.
 */
export function getWorkspaceHmrConfig(httpServer: HttpServer): HmrOptions | undefined {
    const externalDomain = process.env.EXTERNAL_DOMAIN_NAME;
    if (!externalDomain || externalDomain.startsWith('localhost')) return undefined;

    return {
        protocol: 'wss',
        host: externalDomain,
        clientPort: 443,
        server: httpServer,
    };
}
