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
import { getEnabledExtensionKeys, resolveExtensionStates } from '@salesforce/storefront-next-runtime/extensions';
import { resolveDependencies, validateNoOverlappingKeys, type ExtensionConfig } from './dependency-utils';
import { assertRequiredExtensions } from './required-extensions';

/**
 * Throw when the enabled/disabled states of a registry contradict each other: an enabled extension that needs a
 * disabled one, or a selection that misses the registry's `required` field. Also throws when one extension key is
 * contained in another, because markers are matched by substring and would take the state of the wrong extension. A build that runs with such states would
 * bundle code whose dependency is missing, so it fails up front and names the extensions involved.
 *
 * @param config - The extension registry (`src/extensions/config.json`)
 */
export function assertConsistentExtensionStates(config: ExtensionConfig): void {
    validateNoOverlappingKeys(config);
    const states = resolveExtensionStates(config);
    for (const key of getEnabledExtensionKeys(states)) {
        // Transitive, so a disabled link anywhere in the chain is named rather than reported on its dependents.
        const disabled = resolveDependencies(key, config).find((dependency) => states[dependency] === false);
        if (disabled) {
            throw new Error(`Extension ${key} is enabled, but needs ${disabled}, which is disabled.`);
        }
    }
    assertRequiredExtensions(getEnabledExtensionKeys(states), config.required);
}
