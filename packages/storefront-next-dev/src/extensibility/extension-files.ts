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
 * Files an extension owns but that belong at a path of the project outside its folder, e.g. a doc that sits next to
 * the other docs in `docs/`.
 *
 * Routes, locales and config are merged by scanning the extension folders; nothing does that for other files, so the
 * registry names them (`files`) and this module moves them: from `<folder>/<path>` to `<path>` when the extension is
 * enabled, and deletes `<path>` when it is removed. A disabled extension's file never leaves its folder, so the folder
 * deletion takes it along.
 */
import fs from 'fs';
import path from 'path';
import type { ExtensionMeta } from './extension-config';
import { findMarkdownFiles, pathKey, relocateLinksInFile, type MovedFiles } from './markdown-links';
import { assertDestinationInsideProject, isInside, resolveExtensionFolder } from './path-util';

/**
 * `true` for a relative path of `/`-separated segments, none of them empty, `.` or `..`. A `:` is refused as well: on
 * Windows it makes a drive-relative path (`C:x.md`) or addresses an alternate data stream (`x.md:stream`).
 */
const isRelativePath = (entry: unknown): entry is string =>
    typeof entry === 'string' &&
    !entry.includes('\\') &&
    !entry.includes(':') &&
    !path.posix.isAbsolute(entry) &&
    !path.win32.isAbsolute(entry) &&
    entry.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');

/**
 * The registry may come from a foreign project and the paths are used to move and delete files, so each must be a
 * relative path that stays below the folder it is resolved against.
 * @throws if `files` is not a list of relative paths
 */
export function validateExtensionFiles(extension: ExtensionMeta): void {
    if (extension.files === undefined) return;
    if (!Array.isArray(extension.files)) {
        throw new Error(`Extension "${extension.name}": files must be a list of relative paths`);
    }
    for (const entry of extension.files) {
        if (!isRelativePath(entry)) {
            throw new Error(`Extension file ${JSON.stringify(entry)} must be a relative path below the project root`);
        }
    }
}

/** Remove `directory` and its parents while they are empty, stopping at `stop`, which is kept. */
function pruneEmptyDirectories(directory: string, stop: string): void {
    for (
        let current = directory;
        isInside(stop, current) && fs.existsSync(current) && fs.readdirSync(current).length === 0;
        current = path.dirname(current)
    ) {
        fs.rmdirSync(current);
    }
}

type PlannedFile = { source: string; destination: string };

/**
 * The files `hoistExtensionFiles` would move, with every one of them checked: the extension folder is read from
 * `<sourceDirectory>/src/extensions`, the destinations are below `projectDirectory`. A file the folder does not hold is
 * skipped.
 */
function planHoist(sourceDirectory: string, projectDirectory: string, extension: ExtensionMeta): PlannedFile[] {
    validateExtensionFiles(extension);
    if (!extension.files?.length || !extension.folder) return [];

    const extensionsDirectory = path.join(sourceDirectory, 'src', 'extensions');
    const folder = resolveExtensionFolder(extensionsDirectory, extension.folder);
    // A folder that is a symlink must not carry the files of another place into the project.
    if (fs.existsSync(folder) && !isInside(fs.realpathSync(extensionsDirectory), fs.realpathSync(folder))) {
        throw new Error(`Extension folder "${extension.folder}" resolves outside the extensions directory`);
    }
    const planned: PlannedFile[] = [];
    for (const entry of extension.files) {
        const source = path.join(folder, entry);
        if (!fs.existsSync(source)) continue;
        // A symlink in the extension must not carry a file from outside it into the project.
        if (!isInside(fs.realpathSync(folder), fs.realpathSync(source))) {
            throw new Error(`Extension file "${entry}" resolves outside the extension folder`);
        }
        // A link that stays inside the folder is moved as a link and its relative target is read from the new place,
        // which can be outside the project: the link rewrite would read and write through it.
        if (fs.lstatSync(source).isSymbolicLink()) throw new Error(`Extension file "${entry}" is a symlink`);
        if (!fs.statSync(source).isFile()) throw new Error(`Extension file "${entry}" is not a file`);
        const destination = path.join(projectDirectory, entry);
        assertDestinationInsideProject(
            projectDirectory,
            destination,
            `Extension file "${entry}" would be written outside the project directory`
        );
        planned.push({ source, destination });
    }
    return planned;
}

/**
 * Refuse, without touching anything, what {@link hoistExtensionFiles} would refuse. Lets a caller learn that before it
 * changes anything else, for several extensions at once.
 * @throws if an entry is not a file, resolves, symlinks included, outside the extension folder or to a destination
 * outside the project
 */
export function assertExtensionFilesHoistable(projectDirectory: string, extension: ExtensionMeta): void {
    planHoist(projectDirectory, projectDirectory, extension);
}

/**
 * Move the extension's files from its folder to the same path in the project. A file the extension folder does not
 * hold is skipped, so running it again is harmless; one the project already has is kept, since the project may have
 * edited it, and the extension's copy is dropped. Directories the move empties inside the extension folder are removed.
 *
 * Every file is checked before the first one moves. The relative links are written for the place the files have in the
 * extension folder and are rewritten for the new place: the links in a moved file, and the links to a moved file in the
 * project's markdown files.
 * @returns the absolute paths of the files that were moved
 * @throws if {@link assertExtensionFilesHoistable} would
 */
export function hoistExtensionFiles(projectDirectory: string, extension: ExtensionMeta): string[] {
    const planned = planHoist(projectDirectory, projectDirectory, extension);
    if (planned.length === 0) return [];

    const folder = resolveExtensionFolder(path.join(projectDirectory, 'src', 'extensions'), extension.folder as string);
    const hoisted: string[] = [];
    const moved: MovedFiles = new Map(planned.map(({ source, destination }) => [pathKey(source), destination]));
    for (const { source, destination } of planned) {
        if (fs.existsSync(destination)) {
            fs.rmSync(source);
        } else {
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            fs.renameSync(source, destination);
            relocateLinksInFile(destination, path.dirname(source), path.dirname(destination), moved);
            hoisted.push(destination);
        }
        pruneEmptyDirectories(path.dirname(source), folder);
    }
    relocateLinksToMovedFiles(projectDirectory, moved);
    return hoisted;
}

/** Point the links of the project's markdown files that lead to a moved file at its new place. */
function relocateLinksToMovedFiles(projectDirectory: string, moved: MovedFiles): void {
    for (const file of findMarkdownFiles(projectDirectory)) {
        relocateLinksInFile(file, path.dirname(file), path.dirname(file), moved);
    }
}

/** The files `copyExtensionFilesFromSource` would copy, with every one of them checked. */
function planCopy(sourceDirectory: string, projectDirectory: string, extension: ExtensionMeta): PlannedFile[] {
    validateExtensionFiles(extension);
    const planned: PlannedFile[] = [];
    for (const entry of extension.files ?? []) {
        const source = path.join(sourceDirectory, entry);
        const destination = path.join(projectDirectory, entry);
        if (!fs.existsSync(source) || fs.existsSync(destination)) continue;
        if (!isInside(fs.realpathSync(sourceDirectory), fs.realpathSync(source))) {
            throw new Error(`Extension file "${entry}" resolves outside the source project`);
        }
        if (!fs.statSync(source).isFile()) throw new Error(`Extension file "${entry}" is not a file`);
        assertDestinationInsideProject(
            projectDirectory,
            destination,
            `Extension file "${entry}" would be written outside the project directory`
        );
        planned.push({ source, destination });
    }
    return planned;
}

/**
 * Refuse, without touching anything, what installing the extension's files from `sourceDirectory` would refuse: what
 * {@link copyExtensionFilesFromSource} and {@link hoistExtensionFiles} refuse. Lets the installation learn that before
 * it copies the extension folder.
 * @throws if either would
 */
export function assertExtensionFilesInstallable(
    sourceDirectory: string,
    projectDirectory: string,
    extension: ExtensionMeta
): void {
    planCopy(sourceDirectory, projectDirectory, extension);
    planHoist(sourceDirectory, projectDirectory, extension);
}

/**
 * Copy the extension's files that a source project keeps at their project path, not in the extension folder: a project
 * generated from the published template, where they were moved already. A file the project has, or the source does not
 * have, is skipped. The links in the files are written for that place and stay as they are.
 *
 * Every file is checked before the first one is copied.
 * @throws if an entry is not a file, resolves, symlinks included, outside the source project or to a destination
 * outside the project
 */
export function copyExtensionFilesFromSource(
    sourceDirectory: string,
    projectDirectory: string,
    extension: ExtensionMeta
): void {
    for (const { source, destination } of planCopy(sourceDirectory, projectDirectory, extension)) {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(source, destination);
    }
}

/**
 * Refuse, without touching anything, what {@link removeExtensionFiles} would refuse: a list that is not relative paths,
 * a path that is a directory, or a path whose directory resolves outside the project (symlinks included). Lets a caller
 * learn that before it changes anything else.
 * @throws if a file could not be deleted
 */
export function assertExtensionFilesRemovable(projectDirectory: string, extension: ExtensionMeta): void {
    validateExtensionFiles(extension);
    for (const entry of extension.files ?? []) {
        const target = path.join(projectDirectory, entry);
        // Checked on the directory, so a symlinked directory leading outside the project is refused before deleting in it.
        assertDestinationInsideProject(
            projectDirectory,
            path.dirname(target),
            `Extension file "${entry}" would be deleted outside the project directory`
        );
        if (fs.existsSync(target) && fs.lstatSync(target).isDirectory()) {
            throw new Error(`Extension file "${entry}" is a directory`);
        }
    }
}

/**
 * Delete the extension's files from the project. A file that is not there is skipped: the extension may have been
 * disabled before its files were moved. Nothing is deleted when {@link assertExtensionFilesRemovable} would throw.
 * @returns the absolute paths of the files that were deleted
 */
export function removeExtensionFiles(projectDirectory: string, extension: ExtensionMeta): string[] {
    assertExtensionFilesRemovable(projectDirectory, extension);

    const removed: string[] = [];
    for (const entry of extension.files ?? []) {
        const target = path.join(projectDirectory, entry);
        if (!fs.existsSync(target)) continue;
        fs.rmSync(target);
        removed.push(target);
    }
    return removed;
}
