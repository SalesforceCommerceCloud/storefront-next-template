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

/**
 * The platform integrations a project uses (`runtime.integrations` in `config.server.ts`).
 * Pure and dependency-free so the SDK host, the build and the app all apply the same rule.
 */

/** Integrations a project uses when it does not declare `runtime.integrations`. */
export const DEFAULT_INTEGRATIONS: readonly string[] = Object.freeze(['scapi']);

/**
 * Normalize `runtime.integrations`: omitted means {@link DEFAULT_INTEGRATIONS}, an empty list means none.
 * @throws If the value is not a list of non-empty strings.
 */
export function resolveIntegrationIds(value: unknown): string[] {
    if (value === undefined) return [...DEFAULT_INTEGRATIONS];
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || id === '')) {
        throw new Error('runtime.integrations must be a list of integration ids, for example ["scapi"].');
    }
    return [...new Set(value as string[])];
}

/** Whether a config enables an integration, applying the default when `runtime.integrations` is omitted. */
export function isIntegrationEnabled(
    config: { runtime?: { integrations?: readonly string[] } } | undefined,
    id: string
): boolean {
    return resolveIntegrationIds(config?.runtime?.integrations).includes(id);
}
