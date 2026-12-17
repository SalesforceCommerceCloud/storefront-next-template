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
import type { Express } from 'express';
import { loadRuntimeConfig } from '../config';
import { validateIntegrations, type PlatformIntegration } from '../integrations';
import { createPlatformServer, type PlatformServerOptions } from './platform';

export interface ServerOptions extends PlatformServerOptions {
    /**
     * Integrations to check against the environment before the server starts. Managed Runtime passes the build's
     * list; dev and preview check theirs against `config.server.ts` while loading it and pass none.
     */
    integrations?: readonly PlatformIntegration[];
}

/**
 * Load the configured base path before local dev/preview imports the application.
 * @env MRT_ENV_BASE_PATH Optional base-path override, e.g. `/storefront`; populated from runtime config when configured.
 */
export async function initBasePathEnv(projectDirectory: string): Promise<void> {
    const runtimeConfig = await loadRuntimeConfig(projectDirectory);
    if (runtimeConfig?.ssrParameters?.envBasePath) {
        process.env.MRT_ENV_BASE_PATH = String(runtimeConfig.ssrParameters.envBasePath);
    }
}

/** Check the integrations, then create the server. */
export async function createServer({ integrations = [], ...options }: ServerOptions): Promise<Express> {
    validateIntegrations(integrations, { env: process.env });
    return createPlatformServer(options);
}
