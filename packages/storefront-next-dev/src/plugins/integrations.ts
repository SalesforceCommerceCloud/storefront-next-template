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
import { mergeConfig, type Plugin, type UserConfig } from 'vite';
import { loadRuntimeConfig } from '../config';
import { integrationsMayConfigureVite, resolveIntegrations } from '../integrations';

/**
 * Applies the Vite config contributed by the project's integrations (`runtime.integrations`).
 * `config.server.ts` is only loaded when an integration's trigger variables are set.
 */
export const integrationsPlugin = (): Plugin => ({
    name: 'storefront-next:integrations',
    async config(config, env) {
        if (!integrationsMayConfigureVite(process.env)) return;
        const runtime = await loadRuntimeConfig(config.root ?? process.cwd());
        let contributed: UserConfig = {};
        for (const integration of resolveIntegrations(runtime?.integrations)) {
            const next = integration.configureVite?.(config, env);
            if (next) contributed = mergeConfig(contributed, next);
        }
        return contributed;
    },
});
