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
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { importTypescript } from './ts-import';
import { resolveIntegrations, validateIntegrations, type PlatformIntegration } from '../integrations';

/** What the host needs from `config.server.ts`: the enabled integrations and the app section they read. */
export interface ProjectConfig {
    integrations: PlatformIntegration[];
    app: unknown;
}

/**
 * Load `config.server.ts` (or `SFNEXT_CONFIG_ENTRY`) and run the startup checks of its integrations.
 *
 * @param projectDirectory - Project directory to load the config from
 * @env SFNEXT_CONFIG_ENTRY Optional application-selected config entry, relative to the project root, e.g. `config.custom.server.ts`.
 * @throws If the config file is missing, or an integration's check fails
 */
export async function loadProjectConfig(projectDirectory: string): Promise<ProjectConfig> {
    const configPath = resolve(projectDirectory, process.env.SFNEXT_CONFIG_ENTRY ?? 'config.server.ts');
    const tsconfigPath = resolve(projectDirectory, 'tsconfig.json');

    if (!existsSync(configPath)) {
        throw new Error(
            `config.server.ts not found at ${configPath}.\n` +
                'Please ensure config.server.ts exists in your project root.'
        );
    }

    const loaded = await importTypescript<{ default?: { runtime?: { integrations?: unknown }; app?: unknown } }>(
        configPath,
        { projectDirectory, tsconfigPath }
    );
    const config = loaded.default;
    const integrations = resolveIntegrations(config?.runtime?.integrations);
    // A loaded config always has an app section for the checks to read, even when the file omits it.
    const app = config?.app ?? {};
    validateIntegrations(integrations, { env: process.env, app });
    return { integrations, app };
}
