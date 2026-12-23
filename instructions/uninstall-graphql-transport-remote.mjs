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
 * Uninstall script of the GraphQL remote transport extension (SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE).
 *
 * The extension adds the executor endpoint (`/api/graphql-remote`) a storefront project calls when its `execute()`
 * runs remotely. Markers only reach `.ts`/`.tsx` files and the trimmer only deletes `src/extensions/<folder>`, so this
 * script removes the one line outside the folder that lists the route.
 *
 * The contract of an uninstall script is documented in `src/extensions/README.md`. Besides the default export it
 * exports `paths` and `packageJson`, the files and `package.json` entries the extension owns.
 *
 * The script plans every edit in memory first and writes only when planning succeeds. A second run on a stripped
 * project only reports drift.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Files, directories and globs the extension owns, relative to the project root. */
export const paths = [];

/** The `package.json` entries the extension owns. */
export const packageJson = { scripts: [], dependencies: [], devDependencies: [] };

/** Line rules: `contains` removes every line containing one of the strings. */
const LINES = [{ file: 'scripts/a11yScanCoverage.js', contains: ["'api.graphql-remote'"] }];

/** Refuse a path that resolves outside the project, e.g. a file that is a symlink to elsewhere. */
function assertInside(root, target) {
    const real = fs.realpathSync(target);
    if (real !== root && !real.startsWith(root + path.sep)) {
        throw new Error(`${target} resolves outside the project directory`);
    }
}

function planLineEdits(root, warnings) {
    const edits = [];
    for (const { file, contains } of LINES) {
        const filePath = path.join(root, file);
        if (!fs.existsSync(filePath)) {
            continue;
        }
        assertInside(root, filePath);
        const text = fs.readFileSync(filePath, 'utf8');
        // Each line keeps its own ending, so a file that mixes LF and CRLF round-trips unchanged.
        const lines = text.split(/(?<=\n)/);
        for (const needle of contains.filter((n) => !lines.some((line) => line.includes(n)))) {
            warnings.push(`${file}: no line contains "${needle}"`);
        }
        const next = lines.filter((line) => !contains.some((needle) => line.includes(needle))).join('');
        edits.push({ filePath, text, next });
    }
    return edits;
}

/**
 * @param {{ projectDirectory: string, strict?: boolean }} options
 * @returns {{ modified: string[], warnings: string[] }}
 */
export default function uninstall({ projectDirectory, strict = false }) {
    const root = fs.realpathSync(projectDirectory);
    const warnings = [];

    const lineEdits = planLineEdits(root, warnings);
    if (strict && warnings.length > 0) {
        throw new Error(`GraphQL remote transport uninstall does not fit the project:\n  ${warnings.join('\n  ')}`);
    }

    const modified = [];
    for (const { filePath, text, next } of lineEdits) {
        if (next !== text) {
            fs.writeFileSync(filePath, next);
            modified.push(filePath);
        }
    }
    return { modified, warnings };
}
