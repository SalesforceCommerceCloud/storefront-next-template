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
 *
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultPaper, fileNameFrom } from '../lib/download';
import { ExportPdfButton } from './ExportPdfButton';

describe('defaultPaper', () => {
    it('prints on letter in North America and the Philippines, A4 elsewhere', () => {
        expect(defaultPaper('en-US')).toBe('letter');
        expect(defaultPaper('fr-CA')).toBe('letter');
        expect(defaultPaper('en-GB')).toBe('a4');
        expect(defaultPaper('de')).toBe('a4');
        expect(defaultPaper('not a locale!')).toBe('letter');
    });
});

describe('fileNameFrom', () => {
    it('reads the server-chosen file name, with a fallback', () => {
        expect(fileNameFrom('attachment; filename="site-audit-acme.pdf"')).toBe('site-audit-acme.pdf');
        expect(fileNameFrom(null)).toBe('site-audit-report.pdf');
    });
});

describe('ExportPdfButton', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('downloads the PDF under the server-chosen name', async () => {
        const fetchMock = vi.fn(() =>
            Promise.resolve(
                new Response(new Blob(['%PDF']), {
                    headers: { 'Content-Disposition': 'attachment; filename="site-audit-acme.pdf"' },
                })
            )
        );
        vi.stubGlobal('fetch', fetchMock);
        URL.createObjectURL = vi.fn(() => 'blob:report');
        URL.revokeObjectURL = vi.fn();
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
            this: HTMLAnchorElement
        ) {
            expect(this.download).toBe('site-audit-acme.pdf');
            expect(this.href).toBe('blob:report');
        });

        render(<ExportPdfButton runId="2026-10-14T10-26-00Z" />);
        fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));

        await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
        expect(String(fetchMock.mock.calls[0]?.[0 as never])).toMatch(
            /^\/api\/export\.pdf\?paper=(letter|a4)&run=2026-10-14T10-26-00Z$/
        );
        expect(screen.getByRole('button', { name: 'Export PDF' })).toBeTruthy();
    });

    it('says why an export failed', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.resolve(Response.json({ error: 'Audit is not complete.' }, { status: 409 })))
        );

        render(<ExportPdfButton runId="2026-10-14T10-26-00Z" />);
        fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));

        expect((await screen.findByRole('alert')).textContent).toBe('PDF export failed: Audit is not complete.');
    });
});
