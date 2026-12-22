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
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Export from './export';
import { exportAuditPdf } from '../../audit/export';

vi.mock('../../audit/export', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../audit/export')>()),
    exportAuditPdf: vi.fn(() => Promise.resolve('/project/.site-audit/runs/r/audit-report.pdf')),
}));

const log = vi.fn();

function command(flags: Record<string, unknown>): Export {
    const cmd = new Export([], {} as never);
    vi.spyOn(cmd as any, 'parse').mockResolvedValue({ flags, args: {}, argv: [], raw: [], metadata: {} });
    vi.spyOn(cmd, 'log').mockImplementation(log);
    return cmd;
}

describe('audit export command', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('exports the latest run of .site-audit in the project directory and prints the file', async () => {
        await command({ 'project-directory': '/project', paper: 'letter' }).run();

        expect(exportAuditPdf).toHaveBeenCalledWith(
            expect.objectContaining({
                workspace: path.resolve(path.join('/project', '.site-audit')),
                run: undefined,
                out: undefined,
                paper: 'letter',
            })
        );
        expect(log).toHaveBeenCalledWith('/project/.site-audit/runs/r/audit-report.pdf');
    });

    it('exports a lone --input file to --out on A4, both resolved', async () => {
        await command({ 'project-directory': '/project', input: 'audit-result.json', out: 'r.pdf', paper: 'a4' }).run();

        const [options] = vi.mocked(exportAuditPdf).mock.calls[0] ?? [];
        expect(options).toMatchObject({
            input: path.resolve('audit-result.json'),
            out: path.resolve('r.pdf'),
            paper: 'a4',
        });
        expect(options).not.toHaveProperty('workspace');
    });

    it('passes --run through', async () => {
        await command({ 'project-directory': '/project', run: '2026-10-14T10-26-00Z', paper: 'letter' }).run();

        expect(exportAuditPdf).toHaveBeenCalledWith(expect.objectContaining({ run: '2026-10-14T10-26-00Z' }));
    });
});
