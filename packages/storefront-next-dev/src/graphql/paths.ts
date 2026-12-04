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
/** Longest file name common file systems accept. */
const MAX_SEGMENT_LENGTH = 255;

/**
 * Applies filename-segment restrictions to generated filenames so they are valid on every host.
 * This is a lexical check only: it performs no I/O and does not detect case collisions.
 * @param path - Relative path using `/` separators.
 * @returns False for empty, dot/traversal, or empty-segment paths, reserved device basenames (even with
 * extensions), forbidden/control characters, trailing dots/spaces, or segments longer than 255 characters; otherwise
 * true.
 */
export function isPortableRelativePath(path: string): boolean {
    return path.split('/').every(
        (segment) =>
            segment !== '' &&
            segment !== '.' &&
            segment !== '..' &&
            segment.length <= MAX_SEGMENT_LENGTH &&
            // These control characters are invalid filenames, not separators to normalize away.
            // oxlint-disable-next-line no-control-regex
            !/[<>:"\\|?*\u0000-\u001f]/.test(segment) &&
            !/[. ]$/.test(segment) &&
            !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(segment)
    );
}
