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
 * Compares two schema SDL texts (typically the contract on the target branch and the one in the working tree) and
 * renders the differences for a person or a CI job.
 *
 * `@graphql-inspector/core` is an optional peer dependency and loads on demand.
 */
import { execFileSync } from 'node:child_process';
import { sep } from 'node:path';
import { diffSdl, type ChangeLevel, type SchemaChange } from './schema-diff';

/** The lowest level that fails the check: `breaking`, `dangerous` (breaking too), or `none` (report only). */
export const FAIL_ON_LEVELS = ['breaking', 'dangerous', 'none'] as const;
export type FailOn = (typeof FAIL_ON_LEVELS)[number];

export const REPORT_FORMATS = ['text', 'markdown', 'json'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export interface SchemaComparison {
    changes: SchemaChange[];
    /** Whether a change reaches the `failOn` level. */
    failed: boolean;
    /** The report in the requested format. */
    output: string;
}

const ORDER: ChangeLevel[] = ['BREAKING', 'DANGEROUS', 'NON_BREAKING'];

const FAILING: Record<FailOn, ChangeLevel[]> = {
    breaking: ['BREAKING'],
    dangerous: ['BREAKING', 'DANGEROUS'],
    none: [],
};

function renderText(changes: SchemaChange[]): string {
    if (changes.length === 0) return 'No schema changes.';
    return changes.map((change) => `${change.level.padEnd(12)} ${change.message}`).join('\n');
}

function renderMarkdown(changes: SchemaChange[]): string {
    if (changes.length === 0) return '### GraphQL schema changes\n\nNo schema changes.';
    const count = (level: ChangeLevel) => changes.filter((change) => change.level === level).length;
    const lines = changes.map(
        (change) => `- **${change.level}** ${change.path ? `\`${change.path}\`: ` : ''}${change.message}`
    );
    return [
        '### GraphQL schema changes',
        '',
        `Breaking changes: ${count('BREAKING')} · Dangerous: ${count('DANGEROUS')} · Non-breaking: ${count('NON_BREAKING')}`,
        '',
        ...lines,
    ].join('\n');
}

/**
 * Diffs two schemas and renders the result.
 * @param options.baseSdl - The accepted schema (for example from the target branch).
 * @param options.headSdl - The schema the change proposes.
 * @param options.failOn - The lowest level that sets `failed`.
 * @param options.format - `text`, `markdown` or `json`.
 * @throws {Error} When `@graphql-inspector/core` is not installed or an SDL text does not parse.
 */
export async function compareSchemas(options: {
    baseSdl: string;
    headSdl: string;
    failOn: FailOn;
    format: ReportFormat;
}): Promise<SchemaComparison> {
    const { baseSdl, headSdl, failOn, format } = options;
    const changes = (await diffSdl(baseSdl, headSdl)).sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
    const failed = changes.some((change) => FAILING[failOn].includes(change.level));
    const output =
        format === 'json'
            ? JSON.stringify({ failOn, failed, changes }, null, 2)
            : format === 'markdown'
              ? renderMarkdown(changes)
              : renderText(changes);
    return { changes, failed, output };
}

/** The first line git printed on stderr, or the error's own message. */
function gitFailure(error: unknown): string {
    const stderr = (error as { stderr?: unknown }).stderr;
    const text =
        typeof stderr === 'string' && stderr.trim() ? stderr : error instanceof Error ? error.message : String(error);
    return text.trim().split('\n')[0] as string;
}

/** Large enough for any schema; the default 1 MiB would fail on a big one. */
const MAX_SCHEMA_BYTES = 64 * 1024 * 1024;

/**
 * The content of `file` at git ref `ref`, or `undefined` when the ref exists but has no such file (a new schema).
 * @param options.ref - A commit-ish that is fetched into the repository; not a value that starts with `-`.
 * @param options.file - Path relative to `cwd`, with either separator on Windows.
 * @param options.cwd - Directory inside the repository that `file` is relative to.
 * @throws {Error} When the ref is not available (not fetched, mistyped, not a repository, git missing) or the file cannot
 * be read. Only an absent file means there is nothing to compare, so a failing check never passes by accident.
 */
export function readBaseSchema(options: { ref: string; file: string; cwd: string }): string | undefined {
    const { ref, file, cwd } = options;
    // Git pathspecs take `/` only; a native Windows path would match nothing.
    const spec = file.split(sep).join('/');
    if (ref.startsWith('-')) throw new Error(`Invalid base ref "${ref}"`);
    const git = (args: string[], extra: { maxBuffer?: number } = {}) =>
        String(execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...extra }));
    try {
        git(['rev-parse', '--verify', `${ref}^{commit}`]);
    } catch (error) {
        throw new Error(
            `Base ref "${ref}" is not available (${gitFailure(error)}). Fetch it first, for example: git fetch --depth=1 origin <branch>`
        );
    }
    const entry = git(['ls-tree', ref, '--', `./${spec}`]).trim();
    if (entry === '') return undefined;
    if (!/^\d+ blob /.test(entry)) throw new Error(`${ref}:${file} is not a file`);
    try {
        return git(['show', `${ref}:./${spec}`], { maxBuffer: MAX_SCHEMA_BYTES }).replace(/\r\n/g, '\n');
    } catch (error) {
        throw new Error(`Cannot read ${ref}:${file}: ${gitFailure(error)}`);
    }
}
