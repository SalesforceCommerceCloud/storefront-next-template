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
import type { ExtensionConfig } from './dependency-utils';

export const COMMERCE_BACKENDS = ['b2c', 'b2b'] as const;
export type CommerceBackend = (typeof COMMERCE_BACKENDS)[number];
export const DEFAULT_COMMERCE_BACKEND: CommerceBackend = 'b2c';

/** Validate the single architectural choice before any source is stripped. */
export function parseCommerceBackend(value: unknown): CommerceBackend {
    if (value !== 'b2c' && value !== 'b2b') {
        throw new Error('Commerce backend must be exactly one of "b2c" or "b2b".');
    }
    return value;
}

/** Templates and older extension definitions without compatibility metadata are B2C-only. */
function supportedBackends(value: unknown): CommerceBackend[] {
    if (value === undefined) return [DEFAULT_COMMERCE_BACKEND];
    if (!Array.isArray(value) || value.length === 0) {
        throw new Error('supportedCommerceBackends must be a non-empty array of "b2c" and/or "b2b".');
    }
    return value.map(parseCommerceBackend);
}

export interface CommerceBackendMetadata {
    commerceBackend?: CommerceBackend;
    supportedCommerceBackends?: CommerceBackend[];
}

/** A fixed/generated project cannot be converted to another backend by stripping source. */
export function validateTemplateBackend(metadata: CommerceBackendMetadata, backend: CommerceBackend): void {
    const supported =
        metadata.commerceBackend === undefined
            ? supportedBackends(metadata.supportedCommerceBackends)
            : [parseCommerceBackend(metadata.commerceBackend)];
    if (!supported.includes(backend)) {
        throw new Error(`This template does not support ${backend.toUpperCase()}. Choose a compatible --template.`);
    }
}

/**
 * Filter choices including their transitive dependencies. Keep the complete configuration for
 * trimming: unsupported choices still need their folders and guarded references removed.
 */
export function getCompatibleExtensionKeys(config: ExtensionConfig, backend: CommerceBackend): string[] {
    const compatible = new Map<string, boolean>();
    const visiting = new Set<string>();
    const supports = (key: string): boolean => {
        const known = compatible.get(key);
        if (known !== undefined) return known;
        const extension = config.extensions[key];
        if (!extension) throw new Error(`Unknown extension dependency "${key}".`);
        const declared = supportedBackends(extension.supportedCommerceBackends);
        if (visiting.has(key)) throw new Error(`Circular extension dependency involving "${key}".`);
        visiting.add(key);
        const dependenciesSupported = (extension.dependencies ?? []).map(supports).every(Boolean);
        visiting.delete(key);
        const result = declared.includes(backend) && dependenciesSupported;
        compatible.set(key, result);
        return result;
    };
    return Object.keys(config.extensions).filter(supports);
}
