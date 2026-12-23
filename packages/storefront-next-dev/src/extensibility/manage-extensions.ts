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
import prompts from 'prompts';
import path from 'path';
import fs from 'fs-extra';
import type { ExtensionMeta } from './extension-config';
import trimExtensions, { trimCommerceBackend } from './trim-extensions';
import { assertExtensionFilesInstallable, copyExtensionFilesFromSource, hoistExtensionFiles } from './extension-files';
import { isUninstallScript } from './run-uninstall-script';
import { assertDestinationInsideProject, isInside, resolveExtensionFolder } from './path-util';
import { assertRequiredExtensions, getPinnedExtensions, type RequiredExtensions } from './required-extensions';
import os from 'os';
import { execFileSync } from 'child_process';
import { z } from 'zod';
import {
    getMissingDependencies,
    resolveDependencies,
    resolveDependentsForMultiple,
    validateNoOverlappingKeys,
    type ExtensionConfig,
} from './dependency-utils';
import { isExtensionEnabled } from '@salesforce/storefront-next-runtime/extensions';
import { logger } from '../logger';
import { DEFAULT_COMMERCE_BACKEND, getCompatibleExtensionKeys, parseCommerceBackend } from './commerce-backend';

const EXTENSIONS_DIR = ['src', 'extensions'];
const CONFIG_PATH = [...EXTENSIONS_DIR, 'config.json'];
const EXTENSION_FOLDERS = ['components', 'locales', 'hooks', 'routes'];

const consoleLog = (message: string, type: 'error' | 'success' | 'info') => {
    switch (type) {
        case 'error':
            logger.error(`❌ ${message}`);
            break;
        case 'success':
            logger.info(`✅ ${message}`);
            break;
        default:
            logger.info(message);
            break;
    }
};

/**
 * Get the path to the extension config file
 */
const getExtensionConfigPath = (projectDirectory: string) => {
    return path.join(projectDirectory, ...CONFIG_PATH);
};

/**
 * Check if the project directory contains the extensions directory and config.json file
 */
const getExtensionConfig = (projectDirectory: string): Record<string, ExtensionMeta> => {
    const extensionConfigPath = getExtensionConfigPath(projectDirectory);
    if (!fs.existsSync(extensionConfigPath)) {
        consoleLog(
            `Extension config file not found: ${extensionConfigPath}. Are you running this command in the correct project directory?`,
            'error'
        );
        process.exit(1);
    }
    return JSON.parse(fs.readFileSync(extensionConfigPath, 'utf8')).extensions;
};

/**
 * Read what the registry requires (a minimum number of extensions, or the keys of extensions that must stay), if it
 * declares anything.
 */
const getRequired = (projectDirectory: string): RequiredExtensions | undefined => {
    return JSON.parse(fs.readFileSync(getExtensionConfigPath(projectDirectory), 'utf8')).required;
};

/**
 * Write the extensions to config.json while keeping the registry's other top-level fields
 * (such as `required`).
 */
const writeExtensionConfig = (projectDirectory: string, extensionConfig: Record<string, ExtensionMeta>) => {
    const configPath = getExtensionConfigPath(projectDirectory);
    const registry = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    fs.writeFileSync(configPath, JSON.stringify({ ...registry, extensions: extensionConfig }, null, 4));
};

/**
 * Common function to get the extension selection from the user
 * @param type 'multiselect' | 'select'
 * @param extensionConfig Record<string, ExtensionMeta>
 * @param message string
 * @param installedExtensions string[]
 * @param excludeExtensions string[] extensions to exclude from the list, so we can filter out extensions that are already installed
 * @returns string[]
 */
const getExtensionSelection = async (
    type: 'multiselect' | 'select',
    extensionConfig: Record<string, ExtensionMeta>,
    message: string,
    installedExtensions: string[],
    excludeExtensions: string[] = []
) => {
    consoleLog('\n', 'info');
    const { selectedExtensions } = await prompts({
        type,
        name: 'selectedExtensions',
        message,
        choices: installedExtensions
            .filter((extensionKey: string) => !excludeExtensions.includes(extensionKey))
            .map((extensionKey: string) => ({
                title: `${extensionConfig[extensionKey].name} - ${extensionConfig[extensionKey].description}`,
                value: extensionKey,
            })),
        instructions: false,
    });
    return type === 'multiselect' ? selectedExtensions : [selectedExtensions];
};

/**
 * Handle the uninstallation of extensions
 * @param extensionConfig Record<string, ExtensionMeta>
 * @param options {
    projectDirectory: string;
    extensions?: string[];
}
 * @returns void
 */
const handleUninstall = async (
    extensionConfig: Record<string, ExtensionMeta>,
    options: {
        projectDirectory: string;
        extensions?: string[];
        yes?: boolean;
        strict?: boolean;
    }
) => {
    let installedExtensions: string[] = Object.keys(extensionConfig);
    if (installedExtensions.length === 0) {
        consoleLog('\n You have not installed any extensions yet.', 'error');
        return;
    }
    const required = getRequired(options.projectDirectory);
    // An extension the registry pins cannot be removed, so the prompt does not offer it.
    const pinnedExtensions = getPinnedExtensions(required);
    if (!options.extensions && installedExtensions.every((key) => pinnedExtensions.includes(key))) {
        consoleLog('\n Every installed extension is required and cannot be removed.', 'error');
        return;
    }
    const selectedExtensions = options.extensions
        ? options.extensions
        : await getExtensionSelection(
              'multiselect',
              extensionConfig,
              '🔌 Which extensions would you like to uninstall?',
              installedExtensions,
              pinnedExtensions
          );
    if (selectedExtensions == null || selectedExtensions.length === 0) {
        consoleLog('\n Please select at least one extension to uninstall.', 'error');
        return;
    }

    // Resolve the full dependent chain (in reverse topological order - dependents first)
    const config: ExtensionConfig = { extensions: extensionConfig };
    const allToUninstall = resolveDependentsForMultiple(selectedExtensions, config);

    // Filter to only installed extensions (in case of stale config)
    const installedSet = new Set(installedExtensions);
    const extensionsToUninstall = allToUninstall.filter((key) => installedSet.has(key));

    // Find additional dependents that weren't originally selected
    const selectedSet = new Set(selectedExtensions);
    const additionalDependents = extensionsToUninstall.filter((key) => !selectedSet.has(key));

    // Refuse before prompting or deleting anything when the project would fall short of what the registry requires
    const extensionsToUninstallSet = new Set(extensionsToUninstall);
    installedExtensions = installedExtensions.filter((ext) => !extensionsToUninstallSet.has(ext));
    try {
        assertRequiredExtensions(
            installedExtensions.filter((key) => isExtensionEnabled(extensionConfig[key])),
            required
        );
    } catch (e) {
        consoleLog(`\n ${(e as Error).message}`, 'error');
        return;
    }

    // If there are additional dependents, prompt the user
    if (additionalDependents.length > 0) {
        consoleLog('\n', 'info');
        consoleLog(
            `Uninstalling the selected extension(s) will also uninstall the following dependent extensions:`,
            'info'
        );
        additionalDependents.forEach((depKey) => {
            const depExtension = extensionConfig[depKey];
            // Find which selected extension this depends on
            const dependsOn = selectedExtensions.find((selKey: string) => {
                const selExt = extensionConfig[selKey];
                return selExt && extensionConfig[depKey]?.dependencies?.includes(selKey);
            });
            const dependsOnName = dependsOn ? extensionConfig[dependsOn]?.name : 'selected extension';
            consoleLog(` • ${depExtension?.name || depKey} (depends on ${dependsOnName})`, 'info');
        });
        consoleLog('\n', 'info');

        if (!options.yes) {
            const { confirmUninstall } = await prompts({
                type: 'confirm',
                name: 'confirmUninstall',
                message: `Uninstall all ${extensionsToUninstall.length} extensions?`,
                initial: true,
            });

            if (!confirmUninstall) {
                consoleLog('Uninstallation aborted.', 'info');
                return;
            }
        }
    }

    // Trim the extensions in the source project. The trimmer runs the uninstall scripts of the disabled extensions and deletes
    // the folders of the extensions that are no longer selected.
    await trimExtensions(
        options.projectDirectory,
        Object.fromEntries(installedExtensions.map((ext) => [ext, true])),
        { extensions: extensionConfig, required },
        { strict: Boolean(options.strict), preserveEnabled: true }
    );
    consoleLog(' Extensions uninstalled.', 'success');
};

/**
 * The extension folder as a copy operation from the source project into the project. The `folder` comes from the
 * source project's registry and is stored in the project's registry, where `extensions remove` deletes it again, so one
 * that leaves `src/extensions` is refused, lexically or through a symlink in the source.
 */
const resolveFolders = (
    extension: ExtensionMeta,
    sourceDirectory: string,
    projectDirectory: string
): { source: string; destination: string } | undefined => {
    if (!extension.folder) return undefined;
    const sourceRoot = path.join(sourceDirectory, ...EXTENSIONS_DIR);
    // One check covers both sides: the same relative folder lies inside the source's extensions directory exactly when
    // it lies inside the project's.
    const destination = resolveExtensionFolder(path.join(projectDirectory, ...EXTENSIONS_DIR), extension.folder);
    const source = path.join(sourceRoot, extension.folder);
    if (fs.existsSync(source) && !isInside(fs.realpathSync(sourceRoot), fs.realpathSync(source))) {
        throw new Error(`Extension folder "${extension.folder}" resolves outside the extensions directory`);
    }
    return { source, destination };
};

/** Refuse an instruction file whose destination would land outside the project, through a symlink. */
const assertInstructionDestination = (projectDirectory: string, destination: string, file: string): void =>
    assertDestinationInsideProject(
        projectDirectory,
        destination,
        `Instruction file "${file}" would be written outside the project directory`,
        fs
    );

/**
 * The install and uninstall instruction files the extension names, as copy operations from the source project into the
 * project: the agent reads the install instructions from there, and `extensions remove` runs the uninstall script from
 * there. Paths come from the source project's registry, so one that leaves the source or the project root, lexically or
 * through a symlink, is refused. An uninstall script the source does not contain is refused, because the extension
 * could not be removed again; any other missing file is skipped.
 */
const resolveInstructionFiles = (
    extension: ExtensionMeta,
    sourceDirectory: string,
    projectDirectory: string
): { file: string; source: string; destination: string }[] => {
    const files: { file: string; source: string; destination: string }[] = [];
    for (const file of [extension.installationInstructions, extension.uninstallationInstructions]) {
        if (!file) continue;
        const source = path.resolve(sourceDirectory, file);
        const destination = path.resolve(projectDirectory, file);
        if (!isInside(sourceDirectory, source) || !isInside(projectDirectory, destination)) {
            throw new Error(`Instruction file "${file}" is outside the project directory`);
        }
        if (!fs.existsSync(source)) {
            if (isUninstallScript(file)) throw new Error(`Uninstall script "${file}" is missing from the extension`);
            continue;
        }
        const real = fs.realpathSync(source);
        if (!isInside(fs.realpathSync(sourceDirectory), real)) {
            throw new Error(`Instruction file "${file}" resolves outside the project directory`);
        }
        assertInstructionDestination(projectDirectory, destination, file);
        files.push({ file, source: real, destination });
    }
    return files;
};

/**
 * Install a single extension (internal helper)
 * @returns true if installation succeeded, false otherwise
 */
const installSingleExtension = (
    extensionKey: string,
    srcExtensionConfig: Record<string, ExtensionMeta>,
    extensionConfig: Record<string, ExtensionMeta>,
    tmpDir: string,
    projectDirectory: string
): boolean => {
    const extension = srcExtensionConfig[extensionKey];

    const startTime = Date.now();
    // Validate before anything is copied: a refused extension leaves nothing behind.
    let instructionFiles: { file: string; source: string; destination: string }[];
    let folders: { source: string; destination: string } | undefined;
    try {
        assertExtensionFilesInstallable(tmpDir, projectDirectory, extension);
        folders = resolveFolders(extension, tmpDir, projectDirectory);
        instructionFiles = resolveInstructionFiles(extension, tmpDir, projectDirectory);
    } catch (e) {
        consoleLog(`Error installing ${extension.name}. ${(e as Error).message}`, 'error');
        return false;
    }
    // copy the extension folder to the project directory
    if (folders) {
        fs.copySync(folders.source, folders.destination);
    }
    // A file the project already has is kept: it may carry the project's edits.
    try {
        for (const { file, source, destination } of instructionFiles) {
            // The folder just copied may hold a symlink that the destination now passes through.
            assertInstructionDestination(projectDirectory, destination, file);
            fs.copySync(source, destination, { overwrite: false });
        }
    } catch (e) {
        consoleLog(`Error installing ${extension.name}. ${(e as Error).message}`, 'error');
        return false;
    }
    if (extension.installationInstructions) {
        logger.info(`⏳ Installing ${extension.name}, this will take a few minutes...`);
        try {
            // No shell: the instructions path comes from the source project's registry and must stay a plain argument.
            execFileSync(
                'cursor-agent',
                [
                    '-p',
                    '--force',
                    `Execute the steps specified in the installation instructions file: ${extension.installationInstructions}`,
                    '--output-format',
                    'text',
                ],
                { cwd: projectDirectory, stdio: 'inherit' }
            );
        } catch (e) {
            consoleLog(`Error installing ${extension.name}. ${(e as Error).message}`, 'error');
            return false;
        }
    }
    // The files that belong outside the folder travel inside it, or sit at their project path already when the source
    // project is a generated one. They arrive last, so an extension that fails to install does not leave files in the
    // project that no registry entry accounts for.
    try {
        copyExtensionFilesFromSource(tmpDir, projectDirectory, extension);
        hoistExtensionFiles(projectDirectory, extension);
    } catch (e) {
        consoleLog(`Error installing ${extension.name}. ${(e as Error).message}`, 'error');
        return false;
    }
    // update config.json to include the installed extension; `enabled` is explicit so that an opt-in source entry
    // (`defaultOn: false`) does not leave the extension off in the project that chose to install it
    extensionConfig[extensionKey] = { ...extension, enabled: true };
    writeExtensionConfig(projectDirectory, extensionConfig);
    consoleLog(`${extension.name} was installed successfully. (${Date.now() - startTime}ms)`, 'success');
    return true;
};

/**
 * Handle the installation of extensions
 * @param extensionConfig
 * @param options {
    sourceGithubUrl?: string;
    projectDirectory: string;
    extensions?: string[];
}
 * @returns
 */
const handleInstall = async (
    extensionConfig: Record<string, ExtensionMeta>,
    options: {
        sourceGitUrl?: string;
        projectDirectory: string;
        extensions?: string[];
    }
) => {
    const { sourceGitUrl } = await prompts({
        type: 'text',
        name: 'sourceGitUrl',
        message: '🌐 What is the Git URL for the extensions project?',
        initial: options.sourceGitUrl,
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `sfnext-extensions-${Date.now()}`));
    // No shell, and `--` so a URL that starts with a dash cannot be read as an option.
    execFileSync('git', ['clone', '--', sourceGitUrl, tmpDir]);
    const srcExtensionConfig = getExtensionConfig(tmpDir);
    if (srcExtensionConfig == null || Object.keys(srcExtensionConfig).length === 0) {
        consoleLog(
            `No extensions found in the source project, please check ${path.join(...CONFIG_PATH)} exists in ${sourceGitUrl} and contains at least one extension.`,
            'error'
        );
        return;
    }
    const packagePath = path.join(options.projectDirectory, 'package.json');
    const packageJson = fs.existsSync(packagePath) ? JSON.parse(fs.readFileSync(packagePath, 'utf8')) : {};
    const backend = parseCommerceBackend(packageJson.storefrontNext?.commerceBackend ?? DEFAULT_COMMERCE_BACKEND);
    const compatible = getCompatibleExtensionKeys({ extensions: srcExtensionConfig }, backend);
    if (compatible.length === 0) {
        consoleLog(`No source extensions support ${backend.toUpperCase()}.`, 'info');
        fs.rmSync(tmpDir, { recursive: true, force: true });
        return;
    }
    const selectedExtensions = options.extensions
        ? options.extensions
        : await getExtensionSelection(
              'select',
              srcExtensionConfig,
              '🔌 Which extension would you like to install?',
              compatible,
              Object.keys(extensionConfig)
          );
    if (selectedExtensions == null || selectedExtensions.length !== 1 || selectedExtensions[0] == null) {
        consoleLog('Please select exactly one extension to install.', 'error');
        return;
    }

    const extensionKey = selectedExtensions[0];
    if (!compatible.includes(extensionKey)) {
        consoleLog(
            `Extension "${extensionKey}" does not support ${backend.toUpperCase()} or has incompatible dependencies.`,
            'error'
        );
        fs.rmSync(tmpDir, { recursive: true, force: true });
        return;
    }
    const extension = srcExtensionConfig[extensionKey];

    // Check if cursor cli is installed (needed for any extension with installation instructions)
    const hasInstructionsInChain = Object.values(srcExtensionConfig).some((ext) => ext.installationInstructions);
    if (hasInstructionsInChain) {
        try {
            execFileSync('cursor-agent', ['-v'], { stdio: 'ignore' });
            // oxlint-disable-next-line @typescript-eslint/no-unused-vars
        } catch (e) {
            consoleLog(
                'This extension contains LLM instructions, please install cursor cli and try again. (https://cursor.com/docs/cli/overview)',
                'error'
            );
            return;
        }
    }

    // Resolve dependencies using the source config (which has full dependency information)
    const srcConfig: ExtensionConfig = { extensions: srcExtensionConfig };
    const installedExtensions = Object.keys(extensionConfig);

    // A registered dependency counts as installed, but a disabled one is kept out of the build: installing on top of it
    // would enable this extension next to a dependency the build then rejects. Refuse before anything is copied.
    const disabledDependency = resolveDependencies(extensionKey, srcConfig).find(
        (key) => key !== extensionKey && extensionConfig[key] != null && !isExtensionEnabled(extensionConfig[key])
    );
    if (disabledDependency) {
        consoleLog(
            `${extension.name} needs ${srcExtensionConfig[disabledDependency]?.name ?? disabledDependency}, which is installed but disabled. ` +
                `Set "enabled": true for ${disabledDependency} in ${path.join(...CONFIG_PATH)} and try again.`,
            'error'
        );
        return;
    }

    const missingDeps = getMissingDependencies(extensionKey, installedExtensions, srcConfig);

    // The missingDeps includes the requested extension itself at the end (topological order)
    // We need to present the dependencies (all except the last item) to the user
    const dependenciesToInstall = missingDeps.slice(0, -1);

    let hasError = false;
    try {
        // If there are missing dependencies, prompt the user
        if (dependenciesToInstall.length > 0) {
            consoleLog('\n', 'info');
            consoleLog(`Installing ${extension.name} requires the following dependencies:`, 'info');
            dependenciesToInstall.forEach((depKey) => {
                const depExtension = srcExtensionConfig[depKey];
                consoleLog(` • ${depExtension?.name || depKey} (not installed)`, 'info');
            });
            consoleLog('\n', 'info');

            const estimatedMinutes = missingDeps.length * 5; // ~5 minutes per extension
            const { confirmInstall } = await prompts({
                type: 'confirm',
                name: 'confirmInstall',
                message: `Install all ${missingDeps.length} extensions? (~${estimatedMinutes} minutes total)`,
                initial: true,
            });

            if (!confirmInstall) {
                consoleLog('Installation aborted.', 'info');
                return;
            }
        }

        // Install extensions in topological order (dependencies first)
        for (const depKey of missingDeps) {
            const success = installSingleExtension(
                depKey,
                srcExtensionConfig,
                extensionConfig,
                tmpDir,
                options.projectDirectory
            );
            if (!success) {
                hasError = true;
                // Continue with remaining extensions - partial installs are allowed
                // Already-installed dependencies remain in config.json
            }
        }
        trimCommerceBackend(options.projectDirectory, backend);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // find all the .original files recursively and report them
    const originalFiles = fs
        .readdirSync(path.join(options.projectDirectory, 'src'), { recursive: true })
        .filter((file: string | Buffer<ArrayBufferLike>) => file.toString().endsWith('.original'));
    if (originalFiles.length > 0) {
        consoleLog(
            '\n📄 The following files were modified. The original files are still available in the same location with the ".original" extension:',
            'info'
        );
        originalFiles.forEach((file: string | Buffer<ArrayBufferLike>) => {
            consoleLog(`- ${file.toString().replace('.original', '')}`, 'info');
        });
    }
    if (!hasError) {
        consoleLog('\n🚀 Installation completed successfully.', 'info');
    }
};

export const manageExtensions = async (options: {
    projectDirectory: string;
    install?: boolean;
    uninstall?: boolean;
    extensions?: string[];
    sourceGitUrl?: string;
    yes?: boolean;
    strict?: boolean;
}) => {
    if (options.install && options.uninstall) {
        consoleLog('Please select either install or uninstall, not both.', 'error');
        return;
    }
    // Initialize operation based on options or user input
    let operation: string | undefined = options.install ? 'install' : options.uninstall ? 'uninstall' : undefined;
    const extensionConfig: Record<string, ExtensionMeta> = getExtensionConfig(options.projectDirectory);

    if (operation == null) {
        const value = await prompts({
            type: 'select',
            name: 'operation',
            message: '🤔 What would you like to do?',
            choices: [
                { title: 'Install extensions', value: 'install' },
                { title: 'Uninstall extensions', value: 'uninstall' },
            ],
        });
        operation = value.operation;
    }
    if (operation === 'uninstall') {
        await handleUninstall(extensionConfig, options);
    } else {
        await handleInstall(extensionConfig, options);
    }
};

const getExtensionMarker = (val: string) => {
    return `SFDC_EXT_${val.toUpperCase().replaceAll(' ', '_').replaceAll('-', '_')}`;
};

const getExtensionFolderName = (val: string) => {
    return val.toLowerCase().replaceAll(' ', '-').trim();
};

const getExtensionNameSchema = (projectDirectory: string, extensionConfig: Record<string, ExtensionMeta>) => {
    return z
        .object({
            name: z.string().regex(/^[a-zA-Z0-9 _-]+$/, {
                message: 'Extension name can only contain alphanumeric characters, spaces, dashes, or underscores',
            }),
        })
        .superRefine((data: { name: string }, ctx: z.RefinementCtx) => {
            if (extensionConfig[getExtensionMarker(data.name)]) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `Extension "${data.name}" already exists`,
                });
            }
            if (fs.existsSync(path.join(projectDirectory, ...EXTENSIONS_DIR, getExtensionFolderName(data.name)))) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `Extension directory ${getExtensionFolderName(data.name)} already exists`,
                });
            }
        });
};

export const listExtensions = (options: { projectDirectory: string }) => {
    const extensionConfig: Record<string, ExtensionMeta> = getExtensionConfig(options.projectDirectory);
    consoleLog('The following extensions are installed:', 'info');
    Object.keys(extensionConfig).forEach((key) => {
        consoleLog(`- ${extensionConfig[key].name}: ${extensionConfig[key].description}`, 'info');
    });
};

export const createExtension = async (options: { projectDirectory: string; name: string; description: string }) => {
    const { projectDirectory, name, description } = options;
    const extensionConfig: Record<string, ExtensionMeta> = getExtensionConfig(projectDirectory);
    let extensionName = name;
    let extensionDescription = description;
    if (extensionName == null || extensionName.trim() === '') {
        const value = await prompts({
            type: 'text',
            name: 'extensionName',
            message: 'What would you like to name the extension? (e.g., "My Extension")',
        });
        extensionName = value.extensionName;
    }
    const extensionNameSchema = getExtensionNameSchema(projectDirectory, extensionConfig);
    const result = extensionNameSchema.safeParse({ name: extensionName });
    if (!result.success) {
        const firstIssueMessage = result.error.issues?.[0]?.message;
        consoleLog(firstIssueMessage, 'error');
        return;
    }
    if (extensionDescription == null || extensionDescription.trim() === '') {
        const value = await prompts({
            type: 'text',
            name: 'extensionDescription',
            message: 'How would you describe the extension?',
        });
        extensionDescription = value.extensionDescription;
    }
    const folderName = getExtensionFolderName(extensionName);
    const marker = getExtensionMarker(extensionName);
    const extension: ExtensionMeta = {
        name: extensionName,
        description: extensionDescription,
        installationInstructions: '',
        uninstallationInstructions: '',
        folder: folderName,
        dependencies: [],
    };
    // Markers are matched by substring, so a key inside another key would trim the wrong code later.
    try {
        validateNoOverlappingKeys({ extensions: { ...extensionConfig, [marker]: extension } });
    } catch (e) {
        consoleLog(`\n ${(e as Error).message}`, 'error');
        return;
    }
    // create the extension directory and a read me file
    const extensionFolderPath = path.join(projectDirectory, ...EXTENSIONS_DIR, folderName);
    fs.mkdirSync(extensionFolderPath, { recursive: true });
    EXTENSION_FOLDERS.forEach((folder) => {
        fs.mkdirSync(path.join(extensionFolderPath, folder), { recursive: true });
    });
    fs.writeFileSync(path.join(extensionFolderPath, 'README.md'), `# ${extensionName}\n\n${extensionDescription}`);
    // update the extension config.json file
    extensionConfig[marker] = extension;
    writeExtensionConfig(projectDirectory, extensionConfig);
    consoleLog(`Extension "${extensionName}" scaffolding was created successfully.`, 'success');
};
