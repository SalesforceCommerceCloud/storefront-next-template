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
import type { ExtensionStates } from './states';

/** Substring every extension marker contains; a source without it needs no trimming. */
export const EXTENSION_MARKER = '@sfdc-extension';
const SINGLE_LINE_MARKER = '@sfdc-extension-line';
const BLOCK_MARKER_START = '@sfdc-extension-block-start';
const BLOCK_MARKER_END = '@sfdc-extension-block-end';
const FILE_MARKER = '@sfdc-extension-file';

export type TrimSourceOptions = {
    /** Leave an empty line where a line was removed, so the line numbers of what remains do not move. */
    preserveLines?: boolean;
    /** Receives a message for each marker that matches no extension; without it such markers are ignored silently. */
    warn?: (message: string) => void;
};

/** What the markers of a source file make of it: the file as a whole is dropped, or this (possibly unchanged) source stays. */
export type TrimmedSource = { removed: true; extension: string } | { removed: false; source: string };

/**
 * Apply the extension markers of one source file to the enabled/disabled states: `@sfdc-extension-file` drops the
 * file of a disabled extension, `@sfdc-extension-line` drops its marker and the line below, and
 * `@sfdc-extension-block-start`/`-end` drop everything in between. Pure: the trimmer writes the result to disk, the
 * build gate hands it to the bundler.
 *
 * @param source - The source file's content
 * @param extensions - Enabled (`true`) or disabled (`false`) per extension key; must not be empty
 * @param filePath - Only for messages
 * @param options - See `TrimSourceOptions`
 * @throws When block markers do not pair up
 */
export function trimSource(
    source: string,
    extensions: ExtensionStates,
    filePath: string,
    options: TrimSourceOptions = {}
): TrimmedSource {
    // If the file is guarded by a file-level marker and the extension is disabled, the file goes entirely
    if (source.includes(FILE_MARKER)) {
        // find() always returns a line since the if condition ensures marker exists, and FILE_MARKER has no newlines
        const markerLine = source.split('\n').find((line) => line.includes(FILE_MARKER)) as string;
        const extMatch = Object.keys(extensions).find((ext) => markerLine.includes(ext));
        if (!extMatch) {
            options.warn?.(`File ${filePath} is marked with ${markerLine} but it does not match any known extensions`);
        } else if (extensions[extMatch] === false) {
            return { removed: true, extension: extMatch };
        }
    }

    if (!Object.keys(extensions).some((key) => source.includes(key))) {
        return { removed: false, source };
    }

    const lines = source.split('\n');
    const newLines: string[] = [];
    const blockMarkers: { extension: string }[] = [];
    let skippingBlock = false;
    let i = 0;
    const dropped = (count: number) => {
        if (options.preserveLines) newLines.push(...Array<string>(count).fill(''));
    };

    while (i < lines.length) {
        const line = lines[i];
        if (line.includes(SINGLE_LINE_MARKER)) {
            const matchingExtension = Object.keys(extensions).find((extension) => line.includes(extension));
            if (matchingExtension && extensions[matchingExtension] === false) {
                // Skip the marker line and the next line (the actual code line)
                dropped(Math.min(2, lines.length - i));
                i += 2;
                continue;
            }
        } else if (line.includes(BLOCK_MARKER_START)) {
            const matchingExtension = Object.keys(extensions).find((extension) => line.includes(extension));
            if (matchingExtension) {
                blockMarkers.push({ extension: matchingExtension });
                skippingBlock = blockMarkers.some(({ extension }) => extensions[extension] === false);
            } else {
                options.warn?.(`Unknown marker found in ${filePath} at line ${i}: \n${line}`);
            }
        } else if (line.includes(BLOCK_MARKER_END)) {
            const matchingExtension = Object.keys(extensions).find((extension) => line.includes(extension));
            if (matchingExtension) {
                if (blockMarkers.length === 0) {
                    throw new Error(
                        `Block marker mismatch in ${filePath}, encountered end marker ${matchingExtension} without a matching start marker at line ${i}:\n${lines[i]}`
                    );
                }
                const startMarker = blockMarkers.pop() as { extension: string };
                if (startMarker.extension !== matchingExtension) {
                    throw new Error(
                        `Block marker mismatch in ${filePath}, expected end marker for ${startMarker.extension} but got ${matchingExtension} at line ${i}:\n${lines[i]}`
                    );
                }
                const closedDisabledBlock = extensions[startMarker.extension] === false;
                skippingBlock = blockMarkers.some(
                    ({ extension: blockExtension }) => extensions[blockExtension] === false
                );
                if (closedDisabledBlock || skippingBlock) {
                    // Do not let a nested block change whether its disabled parent is skipped.
                    dropped(1);
                    i++;
                    continue;
                }
            }
        }
        if (!skippingBlock) {
            newLines.push(line);
        } else {
            dropped(1);
        }
        i++;
    }

    if (blockMarkers.length > 0) {
        throw new Error(`Unclosed end marker found in ${filePath}: ${blockMarkers[blockMarkers.length - 1].extension}`);
    }

    return { removed: false, source: newLines.join('\n') };
}
