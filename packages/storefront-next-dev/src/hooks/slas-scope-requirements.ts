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
import { importTypescript } from '../server/ts-import';

/**
 * A storefront feature that needs a SLAS scope on the shopper client.
 *
 * Add an entry here (and a row to the table in the package README) when a new feature depends on a
 * scope that is not part of the default shopper client.
 */
export interface FeatureScopeRequirement {
    /** Human-readable feature name used in the warning. */
    feature: string;
    /** SLAS scope the shopper client must have registered. */
    scope: string;
    /** `config.server.ts` default export `app` section → whether the feature is enabled. */
    isEnabled: (app: Record<string, unknown>) => boolean;
}

/** Feature → required SLAS scope map. Documented in the package README ("SLAS scope check on deploy"). */
export const FEATURE_SCOPE_REQUIREMENTS: readonly FeatureScopeRequirement[] = [
    {
        feature: 'Shopper SEO URL-mapping fallback',
        scope: 'sfcc.shopper-seo',
        // The template calls Shopper SEO for every unmatched route, whatever `app.seoFallback.sites`
        // holds (site policies only shape what is done with the result), so the scope is always needed.
        isEnabled: () => true,
    },
    {
        feature: 'Passwordless login',
        scope: 'sfcc.pwdless_login',
        isEnabled: (app) => isFeatureEnabled(app, 'passwordlessLogin'),
    },
    {
        feature: 'Passkey login',
        scope: 'sfcc.pwdless_login',
        isEnabled: (app) => isFeatureEnabled(app, 'passkey'),
    },
];

/** True when `app.features.<name>.enabled` is `true` in the loaded config. */
function isFeatureEnabled(app: Record<string, unknown>, name: string): boolean {
    const features = app.features as Record<string, { enabled?: unknown } | undefined> | undefined;
    return features?.[name]?.enabled === true;
}

export interface MissingFeatureScope {
    feature: string;
    scope: string;
}

/**
 * Load the `app` section of the project's `config.server.ts` (static defaults; runtime
 * `PUBLIC__app__*` overrides are not applied). Returns undefined when it cannot be read.
 */
export async function loadAppConfig(projectDirectory: string): Promise<Record<string, unknown> | undefined> {
    const configPath = resolve(projectDirectory, 'config.server.ts');
    if (!existsSync(configPath)) return undefined;
    const loaded = await importTypescript<{ default?: { app?: Record<string, unknown> } }>(configPath, {
        projectDirectory,
    });
    return loaded.default?.app;
}

/** Enabled features whose required scope is absent from `scopes`. */
export function findMissingFeatureScopes(
    app: Record<string, unknown>,
    scopes: readonly string[],
    requirements: readonly FeatureScopeRequirement[] = FEATURE_SCOPE_REQUIREMENTS
): MissingFeatureScope[] {
    return requirements
        .filter((r) => r.isEnabled(app) && !scopes.includes(r.scope))
        .map(({ feature, scope }) => ({ feature, scope }));
}

/** Warning text for one missing scope: the feature, the scope and how to fix it. */
export function formatMissingScopeWarning({ feature, scope }: MissingFeatureScope, clientId: string): string {
    return (
        `SLAS client "${clientId}" is missing the ${scope} scope, which ${feature} needs.\n` +
        `Add ${scope} to the client's scopes (SLAS Admin API or the b2c CLI "slas client" commands), ` +
        `otherwise the feature's SCAPI calls fail with a scope error at runtime.`
    );
}
