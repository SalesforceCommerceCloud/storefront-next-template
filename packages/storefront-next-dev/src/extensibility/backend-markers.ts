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
import { parseCommerceBackend, type CommerceBackend } from './commerce-backend';

const MARKER = /^\s*(?:\/\/|\/\*|\{\/\*|<!--)\s*@sfdc-backend-/;
const COMPLETE_MARKER =
    /^\s*(?:\/\/\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*|\/\*\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*\*\/|\{\/\*\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*\*\/\}|<!--\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*-->)\s*$/;

/**
 * Select only explicit backend exceptions; unmarked code is shared and retained verbatim.
 * Markers occupy their own comment line. Retained markers are removed too, so generated
 * projects contain the selected implementation, not a runtime B2B/B2C switch.
 * Returns null for a whole file belonging to the other backend. Validation is side-effect-free.
 */
export function stripBackendMarkers(source: string, backend: CommerceBackend, filePath: string): string | null {
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const lines = source.split(/\r?\n/);
    const blocks: CommerceBackend[] = [];
    const output: string[] = [];
    let fileBackend: CommerceBackend | undefined;
    let skipNext = false;
    let lineGuard = false;
    let found = false;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (!MARKER.test(line)) {
            if (!skipNext && blocks.every((owner) => owner === backend)) output.push(line);
            skipNext = false;
            lineGuard = false;
            continue;
        }
        const fail = (message: string): never => {
            throw new Error(`Backend marker error in ${filePath}:${index + 1}: ${message}`);
        };
        if (index > 0 && /^\s*(?:\/\/|\/\*|\{\/\*)\s*@sfdc-extension-line\b/.test(lines[index - 1])) {
            fail('Use an extension block, not an extension-line marker, around backend markers.');
        }
        if (lineGuard) fail('A line marker must be followed by a source line, not another marker.');
        const match = COMPLETE_MARKER.exec(line);
        if (!match) return fail('Expected a standalone @sfdc-backend line, block-start, block-end or file marker.');
        const kind = match[1] ?? match[3] ?? match[5] ?? match[7];
        const rawBackend = match[2] ?? match[4] ?? match[6] ?? match[8];
        if (rawBackend !== 'b2c' && rawBackend !== 'b2b') fail('Backend must be "b2c" or "b2b".');
        const owner = parseCommerceBackend(rawBackend);
        found = true;
        if (kind === 'file') {
            if (fileBackend || blocks.length) fail('Use one file marker outside any block.');
            fileBackend = owner;
        } else if (kind === 'block-start') {
            blocks.push(owner);
        } else if (kind === 'block-end') {
            if (blocks.pop() !== owner) fail(`Unmatched block-end for ${owner}.`);
        } else {
            if (index + 1 >= lines.length || !lines[index + 1].trim())
                fail('Line marker has no following source line.');
            if (/^\s*(?:\/\/|\/\*|\{\/\*)\s*@sfdc-extension-/.test(lines[index + 1])) {
                fail('Use a backend block, not a backend-line marker, around extension markers.');
            }
            lineGuard = true;
            skipNext = owner !== backend;
        }
    }
    if (blocks.length) throw new Error(`Backend marker error in ${filePath}: Unclosed ${blocks.at(-1)} block.`);
    if (fileBackend && fileBackend !== backend) return null;
    return found ? output.join(newline) : source;
}
