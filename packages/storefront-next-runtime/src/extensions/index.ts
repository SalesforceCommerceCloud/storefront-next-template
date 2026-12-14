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
// WARNING: This entry point is server-only (`readExtensionRegistry` uses Node file APIs).
export {
    filterEnabledExtensionFolders,
    getEnabledExtensionKeys,
    isExtensionEnabled,
    isExtensionFolderEnabled,
    resolveExtensionStates,
    type ExtensionEntry,
    type ExtensionRegistry,
    type ExtensionStates,
} from './states';
export {
    EXTENSION_REGISTRY_FILE,
    getExtensionRegistryFiles,
    readExtensionRegistry,
    readExtensionRegistrySync,
} from './read-registry';
export { EXTENSION_MARKER, trimSource, type TrimmedSource, type TrimSourceOptions } from './trim-source';
export { importWithExtensionStates, type ExtensionImporter } from './import-with-extension-states';
