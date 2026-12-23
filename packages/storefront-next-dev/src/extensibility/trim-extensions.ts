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
 * Utility to trim the directory to remove unused components and unused extensions.
 * This is used to reduce the size of the project by removing the code that is not part of the selected extensions.
 */
import fs from 'fs';
import path from 'path';
import type ExtensionConfig from './extension-config';
import type { ExtensionMeta } from './extension-config';
import { isSupportedFileExtension, resolveExtensionFolder } from './path-util';
import {
    assertExtensionFilesHoistable,
    assertExtensionFilesRemovable,
    hoistExtensionFiles,
    removeExtensionFiles,
    validateExtensionFiles,
} from './extension-files';
import { isUninstallScript, runUninstallScript } from './run-uninstall-script';
import { assertRequiredExtensions } from './required-extensions';
import { resolveDependentsForMultiple, validateNoOverlappingKeys } from './dependency-utils';
import { isExtensionEnabled, trimSource, type ExtensionStates } from '@salesforce/storefront-next-runtime/extensions';
import { logger } from '../logger';
import { formatFilesWithBundledBiome } from '../utils/format-with-project-biome';
import { stripBackendMarkers } from './backend-markers';
import { DEFAULT_COMMERCE_BACKEND, parseCommerceBackend, type CommerceBackend } from './commerce-backend';
import { generateCustomClientsFile } from '../scapi/generate-custom-clients';
import { readAllSchemaMetadata } from '../scapi/schema-utils';
import { aggregateExtensionLocales } from '../i18n/aggregate-extension-locales';

/** Traverse the same supported source files for backend and optional-extension stripping. */
function processSourceDirectory(
    directory: string,
    process: (filePath: string) => boolean,
    includeDocs = false
): string[] {
    const modifiedFiles: string[] = [];
    for (const file of fs.readdirSync(directory)) {
        if (file === 'node_modules' || file === '.git') continue;
        const filePath = path.join(directory, file);
        const stats = fs.lstatSync(filePath);
        if (stats.isSymbolicLink()) continue;
        if (stats.isDirectory()) modifiedFiles.push(...processSourceDirectory(filePath, process, includeDocs));
        else if ((isSupportedFileExtension(file) || (includeDocs && /\.(md|html)$/.test(file))) && process(filePath))
            modifiedFiles.push(filePath);
    }
    return modifiedFiles;
}

/**
 * Apply the required backend choice independently of optional extensions, including when
 * no extensions exist. Validate every backend fence before changing any source files.
 * Unmarked files are retained; this pass does not infer file ownership or repair imports.
 */
export function trimCommerceBackend(directory: string, backend: CommerceBackend = DEFAULT_COMMERCE_BACKEND): void {
    parseCommerceBackend(backend);
    const changes: Array<{ filePath: string; source: string | null }> = [];
    processSourceDirectory(
        directory,
        (filePath) => {
            const original = fs.readFileSync(filePath, 'utf8');
            const source = stripBackendMarkers(original, backend, filePath);
            if (source !== original) changes.push({ filePath, source });
            return false;
        },
        true
    );
    for (const { filePath, source } of changes) {
        if (source === null) fs.unlinkSync(filePath);
        else fs.writeFileSync(filePath, source);
    }
    formatFilesWithBundledBiome(
        directory,
        changes
            .filter((change) => change.source !== null && isSupportedFileExtension(change.filePath))
            .map((change) => change.filePath)
    );
}

export type TrimOptions = {
    /**
     * Passed to the uninstall scripts of disabled extensions: fail instead of warning when one of their rules
     * matches nothing in the project.
     */
    strict?: boolean;
    /** Removal keeps the activation state of retained extensions. Generation enables the selected ones. */
    preserveEnabled?: boolean;
};

export default async function trimExtensions(
    directory: string,
    selectedExtensions?: Partial<ExtensionStates>,
    extensionConfig?: typeof ExtensionConfig,
    options: TrimOptions = {}
): Promise<void> {
    const startTime = Date.now();

    // read available extensions from config file
    const configuredExtensions: Record<string, ExtensionMeta> = extensionConfig?.extensions || {};
    const extensions: ExtensionStates = {};
    Object.keys(configuredExtensions).forEach((targetKey) => {
        extensions[targetKey] = Boolean(selectedExtensions?.[targetKey]) || false;
    });

    // Markers are matched by substring, so the registry may not hold a key that is part of another key.
    validateNoOverlappingKeys({ extensions: configuredExtensions });

    // The registry may come from a foreign project and its folders are deleted below: refuse one outside src/extensions
    // before anything is edited.
    const extensionsDirectory = path.join(directory, 'src', 'extensions');
    for (const meta of Object.values(configuredExtensions)) {
        if (meta.folder) resolveExtensionFolder(extensionsDirectory, meta.folder);
        validateExtensionFiles(meta);
    }

    // Before the empty-registry return below: an empty registry with a requirement must fail, not skip.
    // Retaining source during removal does not activate an extension. Only active entries count
    // towards the minimum, contribute locales or move files into the project.
    const enabledKeys = Object.keys(extensions).filter(
        (key) => extensions[key] && (!options.preserveEnabled || isExtensionEnabled(configuredExtensions[key]))
    );
    assertRequiredExtensions(enabledKeys, extensionConfig?.required);

    if (Object.keys(extensions).length === 0) {
        logger.debug('No targets found, skipping trim');
        return;
    }

    const disabledKeys = Object.keys(extensions).filter((key) => extensions[key] === false);

    // The files of the enabled extensions move out of their folders now. Every file is checked before the first one
    // moves, so a refusal aborts before anything is moved and before any script or marker edits the project. The files
    // of the disabled extensions are only checked now and deleted once nothing that can still fail is left, so a failing
    // script or marker leaves them in place.
    for (const key of disabledKeys) assertExtensionFilesRemovable(directory, configuredExtensions[key]);
    for (const key of enabledKeys) assertExtensionFilesHoistable(directory, configuredExtensions[key]);
    for (const key of enabledKeys) hoistExtensionFiles(directory, configuredExtensions[key]);

    // Run the uninstall script of each disabled extension before anything else is trimmed. It covers what markers
    // cannot (files outside the extension folder, package.json, text files); a script that fails aborts the run.
    // Dependents run first: the script of an extension a disabled extension depends on may delete files the
    // dependent's script still has rules for, and a rule that matches nothing fails a strict run.
    // Only JSON files go to Biome: it does not format the other file types a script can edit.
    const scriptEdits: string[] = [];
    const scriptOrder = resolveDependentsForMultiple(disabledKeys, { extensions: configuredExtensions }).filter((key) =>
        disabledKeys.includes(key)
    );
    for (const key of scriptOrder) {
        const script = configuredExtensions[key]?.uninstallationInstructions;
        if (isUninstallScript(script)) {
            const edited = await runUninstallScript(directory, script, options.strict === true);
            scriptEdits.push(...edited.filter((filePath) => filePath.endsWith('.json')));
        }
    }

    const modifiedFiles = [
        ...scriptEdits,
        ...processSourceDirectory(directory, (filePath) => processFile(filePath, extensions)),
    ];
    if (extensionConfig?.extensions) {
        // Rewrite config.json BEFORE deleting anything. `updateExtensionConfig` reads and rewrites
        // config.json; if it threw after files or folders were already removed, the project would be
        // left half-trimmed — extension gone but config.json still listing it. The removal of the
        // files was checked up front (`assertExtensionFilesRemovable`), so only the throwing step
        // that cannot be checked in advance comes first, and the two deleting steps follow it.
        modifiedFiles.push(updateExtensionConfig(directory, extensions, options.preserveEnabled));
        for (const key of disabledKeys) removeExtensionFiles(directory, configuredExtensions[key]);
        deleteExtensionFolders(directory, extensions, extensionConfig);
    }
    await regenerateExtensionOutputs(directory, extensions, configuredExtensions, enabledKeys);
    formatFilesWithBundledBiome(
        directory,
        // Disabled extension folders are deleted after their files are trimmed. Do not pass
        // those now-missing paths to Biome along with the files that remain in the project.
        modifiedFiles.filter((filePath) => fs.existsSync(filePath))
    );
    const endTime = Date.now();
    logger.debug(`Trim extensions took ${endTime - startTime}ms`);
}

/**
 * Regenerate the SCAPI custom-client registry and the extension locale files from what the
 * selection keeps, instead of trimming extension markers out of generated code.
 *
 * A schema whose metadata names a disabled extension (`"extension": "<key>"` in its
 * `.meta.json`) is deleted, with its generated types, before the registry is rebuilt.
 */
async function regenerateExtensionOutputs(
    directory: string,
    extensions: ExtensionStates,
    configuredExtensions: Record<string, ExtensionMeta>,
    enabledKeys: string[]
): Promise<void> {
    const scapiDir = path.join(directory, 'src', 'scapi');
    if (fs.existsSync(path.join(scapiDir, 'custom-clients.ts'))) {
        const schemasDir = path.join(scapiDir, 'schemas');
        const generatedDir = path.join(scapiDir, 'generated');
        for (const schema of readAllSchemaMetadata(schemasDir)) {
            if (!schema.extension || extensions[schema.extension] !== false) continue;
            for (const dir of [schemasDir, generatedDir].filter((d) => fs.existsSync(d))) {
                for (const file of fs.readdirSync(dir)) {
                    if (file.startsWith(`${schema.schemaName}.`)) fs.unlinkSync(path.join(dir, file));
                }
            }
        }
        generateCustomClientsFile(scapiDir);
    }
    const selectedFolders = Object.fromEntries(
        enabledKeys
            .map((key) => configuredExtensions[key].folder)
            .filter(Boolean)
            .map((folder) => [folder, true])
    );
    await aggregateExtensionLocales({ projectDirectory: directory, selectedExtensions: selectedFolders, silent: true });
}

/**
 * Update the extension config file to only include the selected extensions.
 * @param projectDirectory - The project directory
 * @param extensionSelections - The selected extensions
 */
function updateExtensionConfig(
    projectDirectory: string,
    extensionSelections: ExtensionStates,
    preserveEnabled = false
): string {
    const extensionConfigPath = path.join(projectDirectory, 'src', 'extensions', 'config.json');
    const extensionConfig = JSON.parse(fs.readFileSync(extensionConfigPath, 'utf8'));
    Object.keys(extensionConfig.extensions).forEach((extensionKey: string) => {
        if (!extensionSelections[extensionKey]) {
            delete extensionConfig.extensions[extensionKey];
        } else if (!preserveEnabled) {
            // Explicit, so that an opt-in entry (`defaultOn: false`) the project chose to keep does not read as off.
            extensionConfig.extensions[extensionKey].enabled = true;
        }
    });
    // Format this alongside the trimmed source files below. Keeping the content write separate
    // from formatting lets the SDK use its pinned Biome instead of executing a project's binary.
    // Other top-level fields (e.g. `required`) are kept: later installs and uninstalls read them.
    const json = JSON.stringify(extensionConfig, null, 4);
    fs.writeFileSync(extensionConfigPath, json, 'utf8');
    return extensionConfigPath;
}

/**
 * Process a file to trim extension-specific code based on markers.
 * @param filePath - The file path to process
 * @param extensions - The extension selections
 */
function processFile(filePath: string, extensions: ExtensionStates): boolean {
    const source = fs.readFileSync(filePath, 'utf-8');
    const trimmed = trimSource(source, extensions, filePath, { warn: (message) => logger.warn(message) });

    if (trimmed.removed) {
        try {
            fs.unlinkSync(filePath);
            logger.debug(`Deleted file ${filePath}`);
        } catch (e: unknown) {
            const error = e as Error;
            logger.error(`Error deleting file ${filePath}: ${error.message}`);
            throw e;
        }
        return false;
    }

    // Only write if content changed
    if (trimmed.source !== source) {
        try {
            fs.writeFileSync(filePath, trimmed.source);
            logger.debug(`Updated file ${filePath}`);
            return true;
        } catch (e: unknown) {
            const error = e as Error;
            logger.error(`Error updating file ${filePath}: ${error.message}`);
            throw e;
        }
    }
    return false;
}

/**
 * Delete extension folders for disabled extensions.
 * @param projectRoot - The project root directory
 * @param extensions - The extension selections
 * @param extensionConfig - The extension configuration
 */
function deleteExtensionFolders(
    projectRoot: string,
    extensions: ExtensionStates,
    extensionConfig: typeof ExtensionConfig & { extensions: Record<string, unknown> }
): void {
    const extensionsDir = path.join(projectRoot, 'src', 'extensions');
    if (!fs.existsSync(extensionsDir)) {
        return;
    }

    const configuredExtensions = extensionConfig.extensions;
    const disabledExtensions = Object.keys(extensions).filter((ext) => extensions[ext] === false);

    disabledExtensions.forEach((extKey) => {
        const extensionMeta = configuredExtensions[extKey] as { folder?: string } | undefined;
        if (extensionMeta?.folder) {
            const extensionFolderPath = path.join(extensionsDir, extensionMeta.folder);
            if (fs.existsSync(extensionFolderPath)) {
                try {
                    fs.rmSync(extensionFolderPath, { recursive: true, force: true });
                    logger.debug(`Deleted extension folder: ${extensionFolderPath}`);
                } catch (err: unknown) {
                    const error = err as Error & { code?: string };
                    if (error.code === 'EPERM') {
                        logger.error(
                            `Permission denied - cannot delete ${extensionFolderPath}. You may need to run with sudo or check permissions.`
                        );
                    } else {
                        logger.error(`Error deleting ${extensionFolderPath}: ${error.message}`);
                    }
                }
            }
        }
    });
}
