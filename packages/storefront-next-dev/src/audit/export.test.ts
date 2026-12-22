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
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { exportAuditPdf, printUrl } from './export';

const tempDir = () => mkdtemp(path.join(os.tmpdir(), 'sfnext-export-'));

describe('printUrl', () => {
    it('addresses the print view, pinned to a run when there is one', () => {
        expect(printUrl('http://127.0.0.1:5000')).toBe('http://127.0.0.1:5000/?print=1');
        expect(printUrl('http://127.0.0.1:5000', '2026-10-14T10-26-00Z')).toBe(
            'http://127.0.0.1:5000/?print=1&run=2026-10-14T10-26-00Z'
        );
    });
});

// Each check fails before a server or a browser starts.
describe('exportAuditPdf input checks', () => {
    it('rejects --run with --input', async () => {
        await expect(exportAuditPdf({ input: 'audit-result.json', run: '2026-10-14T10-26-00Z' })).rejects.toThrow(
            /cannot be used with --input/
        );
    });

    it('rejects an input file that is not there', async () => {
        const missing = path.join(await tempDir(), 'audit-result.json');
        await expect(exportAuditPdf({ input: missing })).rejects.toThrow(/does not exist/);
    });

    it('rejects a workspace with no runs', async () => {
        await expect(exportAuditPdf({ workspace: await tempDir() })).rejects.toThrow(/has no audit runs/);
    });

    it('rejects a run the workspace does not have', async () => {
        const dir = await tempDir();
        await mkdir(path.join(dir, 'runs', '2026-10-01T09-00-00Z'), { recursive: true });
        await expect(exportAuditPdf({ workspace: dir, run: '2026-10-02T09-00-00Z' })).rejects.toThrow(
            /has no run 2026-10-02T09-00-00Z/
        );
    });

    it('rejects a run that has not been finalized', async () => {
        const dir = await tempDir();
        await mkdir(path.join(dir, 'runs', '2026-10-01T09-00-00Z'), { recursive: true });
        await expect(exportAuditPdf({ workspace: dir })).rejects.toThrow(/run finalize first/);
    });

    it('needs a workspace or an input', async () => {
        await expect(exportAuditPdf({})).rejects.toThrow(/Pass a workspace or an audit-result.json/);
    });

    it('reads the latest run when none is named', async () => {
        const dir = await tempDir();
        await mkdir(path.join(dir, 'runs', '2026-10-01T09-00-00Z'), { recursive: true });
        await mkdir(path.join(dir, 'runs', '2026-10-02T09-00-00Z'), { recursive: true });
        await writeFile(path.join(dir, 'runs', '2026-10-01T09-00-00Z', 'audit-result.json'), '{}');
        // Only the older run is finalized, so the latest is the one checked.
        await expect(exportAuditPdf({ workspace: dir })).rejects.toThrow(
            /Run 2026-10-02T09-00-00Z has no audit-result/
        );
    });
});
