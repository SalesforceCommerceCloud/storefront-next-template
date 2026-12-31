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
 * Uninstall script of the GraphQL HTTP transport extension (SFDC_EXT_GRAPHQL_TRANSPORT_HTTP).
 *
 * The extension adds the `/api/graphql` endpoint and the GraphiQL explorer.
 * Markers only reach `.ts`/`.tsx` files and the trimmer only deletes `src/extensions/<folder>`, so this script
 * removes what lives outside the folder: the HTTP operation modules, the persisted-operation manifest and the
 * lines that list its routes. The guides, including the session API guide, belong to the schema extension.
 *
 * The contract of an uninstall script is documented in `src/extensions/README.md`. Besides the default export it
 * exports `paths` and `packageJson`, the files and `package.json` entries the extension owns.
 *
 * The script plans every edit in memory first and writes only when planning succeeds, so a rule that fails to
 * plan leaves the project as it was. A second run on a stripped project only reports drift.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Files, directories and globs the extension owns, relative to the project root. */
export const paths = ['src/graphql/generated/http', 'src/graphql/generated/persisted-operations.json'];

/** The `package.json` entries the extension owns. */
export const packageJson = { scripts: [], dependencies: [], devDependencies: [] };

/**
 * Line rules. `contains` removes every line containing one of the strings; `from`/`to` removes the inclusive
 * range from the first line containing `from` to the next line containing `to`.
 */
const LINES = [
    {
        file: 'scripts/a11yScanCoverage.js',
        contains: ["'api.graphql'", "'api.graphiql'", "'[.]well-known.oauth-authorization-server'", "'api.v1.oauth."],
    },
];

/** Refuse a path that resolves outside the project, e.g. a directory or file that is a symlink to elsewhere. */
function assertInside(root, target) {
    const real = fs.realpathSync(target);
    if (real !== root && !real.startsWith(root + path.sep)) {
        throw new Error(`${target} resolves outside the project directory`);
    }
}

function planDeletions(root, warnings) {
    const targets = [];
    for (const pattern of paths) {
        const matches = fs.globSync(pattern, { cwd: root });
        if (matches.length === 0) {
            warnings.push(`${pattern}: matches nothing`);
        }
        for (const match of matches) {
            const target = path.join(root, match);
            // A pattern segment can name a symlinked directory; deleting inside it would leave the project.
            assertInside(root, path.dirname(target));
            targets.push(target);
        }
    }
    return targets;
}

/** Apply one line rule; a rule that finds nothing is drift, a range that starts but never ends is an error. */
function applyLineRule(lines, rule, warnings) {
    if (rule.contains) {
        for (const needle of rule.contains.filter((n) => !lines.some((line) => line.includes(n)))) {
            warnings.push(`${rule.file}: no line contains "${needle}"`);
        }
        return lines.filter((line) => !rule.contains.some((needle) => line.includes(needle)));
    }
    const start = lines.findIndex((line) => line.includes(rule.from));
    if (start === -1) {
        warnings.push(`${rule.file}: no line contains "${rule.from}", the start of a range`);
        return lines;
    }
    const end = lines.findIndex((line, index) => index >= start && line.includes(rule.to));
    if (end === -1) {
        throw new Error(
            `${rule.file}: the range starts at "${rule.from}" but no line from there contains "${rule.to}"`
        );
    }
    return [...lines.slice(0, start), ...lines.slice(end + 1)];
}

function planLineEdits(root, warnings) {
    const edits = [];
    for (const file of new Set(LINES.map((rule) => rule.file))) {
        const filePath = path.join(root, file);
        if (!fs.existsSync(filePath)) {
            continue;
        }
        assertInside(root, filePath);
        const text = fs.readFileSync(filePath, 'utf8');
        // Each line keeps its own ending, so a file that mixes LF and CRLF round-trips unchanged.
        let lines = text.split(/(?<=\n)/);
        for (const rule of LINES.filter((r) => r.file === file)) {
            lines = applyLineRule(lines, rule, warnings);
        }
        edits.push({ filePath, text, next: lines.join('') });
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

    // Plan: nothing is written until every rule has been evaluated.
    const deletions = planDeletions(root, warnings);
    const lineEdits = planLineEdits(root, warnings);
    if (strict && warnings.length > 0) {
        throw new Error(`GraphQL HTTP transport uninstall does not fit the project:\n  ${warnings.join('\n  ')}`);
    }

    const modified = [];
    for (const { filePath, text, next } of lineEdits) {
        if (next !== text) {
            fs.writeFileSync(filePath, next);
            modified.push(filePath);
        }
    }
    for (const target of deletions) {
        fs.rmSync(target, { recursive: true, force: true });
    }
    return { modified, warnings };
}
