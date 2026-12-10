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
import { useState } from 'react';
import { Button } from '../lib/slds';
import { defaultPaper, fileNameFrom } from '../lib/download';

/**
 * Downloads this run's report as a PDF. The server prints it with the same Chromium that `sfnext audit export`
 * uses, so the file matches what the CLI writes. `runId` is the run on screen, so a newer run started in another
 * terminal is never exported in its place.
 */
export function ExportPdfButton({ runId }: { runId: string }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const exportPdf = async () => {
        setBusy(true);
        setError(null);
        try {
            const params = new URLSearchParams({ paper: defaultPaper(), run: runId });
            const response = await fetch(`/api/export.pdf?${params.toString()}`);
            if (!response.ok) {
                const body = (await response.json().catch(() => ({}))) as { error?: string };
                throw new Error(body.error ?? response.statusText);
            }
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement('a');
            link.href = url;
            link.download = fileNameFrom(response.headers.get('Content-Disposition'));
            link.click();
            // The click has started the download; the object URL is no longer needed.
            setTimeout(() => URL.revokeObjectURL(url), 0);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="slds-grid slds-grid_vertical-align-center audit-gap_x-small">
            {error ? (
                <span role="alert" className="slds-text-color_error slds-text-body_small">
                    PDF export failed: {error}
                </span>
            ) : null}
            <Button
                label={busy ? 'Exporting…' : 'Export PDF'}
                iconCategory="utility"
                iconName="download"
                iconPosition="left"
                disabled={busy}
                onClick={() => void exportPdf()}
            />
        </div>
    );
}
