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
import { validateNoOverlappingKeys } from './dependency-utils';
import { trimSource, type ExtensionStates } from '@salesforce/storefront-next-runtime/extensions';
import { logger } from '../logger';
import { formatFilesWithBundledBiome } from '../utils/format-with-project-biome';

export type TrimOptions = {
    /**
     * Passed to the uninstall scripts of disabled extensions: fail instead of warning when one of their rules
     * matches nothing in the project.
     */
    strict?: boolean;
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
    assertRequiredExtensions(
        Object.keys(extensions).filter((key) => extensions[key]),
        extensionConfig?.required
    );

    if (Object.keys(extensions).length === 0) {
        logger.debug('No targets found, skipping trim');
        return;
    }

    const disabledKeys = Object.keys(extensions).filter((key) => extensions[key] === false);

    // The files of the enabled extensions move out of their folders now. Every file is checked before the first one
    // moves, so a refusal aborts before anything is moved and before any script or marker edits the project. The files
    // of the disabled extensions are only checked now and deleted once nothing that can still fail is left, so a failing
    // script or marker leaves them in place.
    const enabledKeys = Object.keys(extensions).filter((key) => extensions[key]);
    for (const key of disabledKeys) assertExtensionFilesRemovable(directory, configuredExtensions[key]);
    for (const key of enabledKeys) assertExtensionFilesHoistable(directory, configuredExtensions[key]);
    for (const key of enabledKeys) hoistExtensionFiles(directory, configuredExtensions[key]);

    // Run the uninstall script of each disabled extension before anything else is trimmed. It covers what markers
    // cannot (files outside the extension folder, package.json, text files); a script that fails aborts the run.
    // Only JSON files go to Biome: it does not format the other file types a script can edit.
    const scriptEdits: string[] = [];
    for (const key of disabledKeys) {
        const script = configuredExtensions[key]?.uninstallationInstructions;
        if (isUninstallScript(script)) {
            const edited = await runUninstallScript(directory, script, options.strict === true);
            scriptEdits.push(...edited.filter((filePath) => filePath.endsWith('.json')));
        }
    }

    const processDirectory = (dir: string): string[] => {
        const modifiedFiles: string[] = [];
        const files = fs.readdirSync(dir);
        files.forEach((file) => {
            const filePath = path.join(dir, file);
            const stats = fs.statSync(filePath);

            if (!filePath.includes('node_modules')) {
                if (stats.isDirectory()) {
                    modifiedFiles.push(...processDirectory(filePath));
                } else if (isSupportedFileExtension(file)) {
                    if (processFile(filePath, extensions)) {
                        modifiedFiles.push(filePath);
                    }
                }
            }
        });
        return modifiedFiles;
    };

    const modifiedFiles = [...scriptEdits, ...processDirectory(directory)];
    if (extensionConfig?.extensions) {
        // Rewrite config.json BEFORE deleting anything. `updateExtensionConfig` reads and rewrites
        // config.json; if it threw after files or folders were already removed, the project would be
        // left half-trimmed — extension gone but config.json still listing it. The removal of the
        // files was checked up front (`assertExtensionFilesRemovable`), so only the throwing step
        // that cannot be checked in advance comes first, and the two deleting steps follow it.
        modifiedFiles.push(updateExtensionConfig(directory, extensions));
        for (const key of disabledKeys) removeExtensionFiles(directory, configuredExtensions[key]);
        deleteExtensionFolders(directory, extensions, extensionConfig);
    }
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
 * Update the extension config file to only include the selected extensions.
 * @param projectDirectory - The project directory
 * @param extensionSelections - The selected extensions
 */
function updateExtensionConfig(projectDirectory: string, extensionSelections: ExtensionStates): string {
    const extensionConfigPath = path.join(projectDirectory, 'src', 'extensions', 'config.json');
    const extensionConfig = JSON.parse(fs.readFileSync(extensionConfigPath, 'utf8'));
    Object.keys(extensionConfig.extensions).forEach((extensionKey: string) => {
        if (!extensionSelections[extensionKey]) {
            delete extensionConfig.extensions[extensionKey];
        } else {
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
