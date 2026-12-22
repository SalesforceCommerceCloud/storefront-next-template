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
 * What a registry's `required` field holds: a minimum number of enabled extensions, or the keys of the extensions that
 * stay enabled in every project and can never be removed.
 */
export type RequiredExtensions = number | string[];

/**
 * The keys a registry pins: the extensions of a `required` list. A minimum number pins none.
 *
 * @param required - Registry field `required`
 */
export function getPinnedExtensions(required: RequiredExtensions | undefined): string[] {
    return Array.isArray(required) ? required : [];
}

/**
 * Throw when the selection does not meet the registry's `required` field. Every entry point that changes the
 * selection (project creation, trimming, uninstalling) calls this before it changes anything, so a project can never
 * reach a state that violates it.
 *
 * - A number is the fewest extensions that may stay enabled.
 * - A list holds the keys of extensions that must stay enabled; any selection that leaves one out is refused.
 *
 * @param selected - Keys of the extensions that stay enabled
 * @param required - Registry field `required`; `undefined` means nothing is required
 */
export function assertRequiredExtensions(selected: string[], required: RequiredExtensions | undefined): void {
    if (required === undefined) {
        return;
    }
    if (Array.isArray(required)) {
        if (!required.every((key) => typeof key === 'string' && key !== '')) {
            throw new Error(`Invalid required in the extension registry: ${JSON.stringify(required)}`);
        }
        const missing = required.filter((key) => !selected.includes(key));
        if (missing.length > 0) {
            const noun = missing.length === 1 ? 'extension' : 'extensions';
            throw new Error(
                `This project requires the ${noun} ${missing.join(', ')}, which cannot be removed or left out.`
            );
        }
        return;
    }
    if (typeof required !== 'number' || !Number.isInteger(required) || required < 0) {
        throw new Error(`Invalid required in the extension registry: ${String(required)}`);
    }
    if (selected.length < required) {
        const noun = required === 1 ? 'extension' : 'extensions';
        throw new Error(
            `This project requires at least ${required} ${noun}, but ${selected.length} selected. ` +
                `Select at least ${required} ${noun}.`
        );
    }
}
