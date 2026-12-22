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
import { resolveIntegrationIds } from '@salesforce/storefront-next-runtime/config/integrations';
import { scapiIntegration } from './scapi';
import type { IntegrationContext, PlatformIntegration } from './types';

export type { IntegrationContext, PlatformIntegration } from './types';

/** Integrations the SDK host knows. Adding a backend means adding a module and a line here. */
const BUILT_IN: Record<string, PlatformIntegration> = {
    [scapiIntegration.id]: scapiIntegration,
};

/**
 * The integrations selected by `runtime.integrations` (omitted → the default list).
 * @throws If the list is malformed or names an integration the SDK doesn't know.
 */
export function resolveIntegrations(value: unknown): PlatformIntegration[] {
    return resolveIntegrationIds(value).map((id) => {
        const integration = BUILT_IN[id];
        if (!integration) {
            throw new Error(
                `Unknown integration "${id}" in runtime.integrations. Known integrations: ${Object.keys(BUILT_IN).join(', ')}.`
            );
        }
        return integration;
    });
}

/** Run every integration's startup check. */
export function validateIntegrations(integrations: readonly PlatformIntegration[], context: IntegrationContext): void {
    for (const integration of integrations) integration.validate?.(context);
}

/** Collect every integration's banner lines, in list order. */
export function integrationServerInfo(
    integrations: readonly PlatformIntegration[],
    context: IntegrationContext
): Array<[string, string]> {
    return integrations.flatMap((integration) => integration.serverInfo?.(context) ?? []);
}

/** Whether any known integration could contribute Vite config in this environment. */
export function integrationsMayConfigureVite(env: NodeJS.ProcessEnv): boolean {
    return Object.values(BUILT_IN).some(
        (integration) =>
            integration.configureVite !== undefined &&
            (integration.configureViteWhen === undefined || integration.configureViteWhen.some((name) => env[name]))
    );
}
