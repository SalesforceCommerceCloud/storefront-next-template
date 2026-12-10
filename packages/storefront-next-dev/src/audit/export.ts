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
import { access, mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { ensureBrowser } from './playhouse';
import { listRuns, runDir } from './runs';

/**
 * PDF export of a finished audit. The dashboard's print view (`/?print=1`) lays the whole report out as one
 * document; Chromium, the same one `prepare` uses for Playhouse, prints it. The CLI command and the dashboard's
 * Export PDF button both go through {@link renderAuditPdf}, so they produce the same file.
 *
 * Environment variables:
 * - `PLAYHOUSE_CHROME_PATH` (optional): a Chromium or Chrome executable to print with instead of the one Playwright
 *   manages, e.g. `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. Read by `ensureBrowser`.
 */

export const PAPER_SIZES = ['letter', 'a4'] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];

/** The PDF's file name inside a run folder (or beside a lone audit-result.json). */
export const AUDIT_REPORT_PDF = 'audit-report.pdf';

/** How long the print view may take to load the result and lay itself out. */
const RENDER_TIMEOUT_MS = 60_000;

/** The print view sets this attribute on <html> to `ready`, or to `error` with the reason in PRINT_ERROR_ATTRIBUTE. */
export const PRINT_STATE_ATTRIBUTE = 'data-print-state';
export const PRINT_ERROR_ATTRIBUTE = 'data-print-error';

// Chromium prints these templates in its own context: no page CSS applies, and the font size defaults to 0. The
// `title`, `pageNumber` and `totalPages` classes are filled in by Chromium; the title is the print view's
// document.title, so no audit text is ever interpolated here. Its inline literals are deliberate: the page's
// tokens don't reach this context.
const FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 0.6in;font-family:'Salesforce Sans',Arial,sans-serif;font-size:7.5pt;color:#5c5c5c;display:flex;justify-content:space-between;align-items:center;">
  <span class="title"></span>
  <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
</div>`;

export interface RenderOptions {
    paper?: PaperSize;
    /** Progress messages, e.g. the one-time Chromium download. */
    log?: (message: string) => Promise<void>;
}

/**
 * Prints the dashboard page at `url` (a `/?print=1` address on a running audit server) to PDF. Chromium may only
 * load that server's own origin; every other request is aborted.
 */
export async function renderAuditPdf(url: string, { paper = 'letter', log }: RenderOptions = {}): Promise<Uint8Array> {
    const executablePath = await ensureBrowser(log ?? (() => Promise.resolve()));
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
        // A desktop-width viewport so the layout matches what was designed for print, not a phone breakpoint.
        const context = await browser.newContext({ viewport: { width: 1100, height: 1400 } });
        const page = await context.newPage();
        const { origin } = new URL(url);
        await page.route('**/*', (route) =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
        );
        await page.goto(url, { waitUntil: 'load', timeout: RENDER_TIMEOUT_MS });
        await page.waitForSelector(`html[${PRINT_STATE_ATTRIBUTE}]`, { state: 'attached', timeout: RENDER_TIMEOUT_MS });
        const state = await page.getAttribute('html', PRINT_STATE_ATTRIBUTE);
        if (state !== 'ready') {
            const reason = (await page.getAttribute('html', PRINT_ERROR_ATTRIBUTE)) ?? 'unknown error';
            throw new Error(`The report could not be rendered for printing: ${reason}`);
        }
        // Screen media, not print: SLDS ships a print reset (`* { background: transparent !important; color: #000
        // !important }`) that would strip every tone, the cover band and the icon backgrounds. Pagination
        // (break-before/inside) still applies, since page.pdf() lays the page out on paper either way.
        await page.emulateMedia({ media: 'screen' });
        // The SLDS icon sprites load after the first render; wait for them so no icon prints blank.
        await page.waitForLoadState('networkidle', { timeout: RENDER_TIMEOUT_MS });
        const pdf = await page.pdf({
            format: paper === 'a4' ? 'A4' : 'Letter',
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: '<span></span>',
            footerTemplate: FOOTER_TEMPLATE,
            margin: { top: '0.55in', bottom: '0.6in', left: '0.5in', right: '0.5in' },
        });
        return new Uint8Array(pdf);
    } finally {
        // A failed close must not hide the render error.
        await browser.close().catch(() => undefined);
    }
}

/** The print view's address for a run on a server at `origin`. A lone audit-result.json has no run id. */
export function printUrl(origin: string, runId?: string): string {
    return `${origin}/?print=1${runId ? `&run=${encodeURIComponent(runId)}` : ''}`;
}

export interface ExportOptions {
    /** An audit workspace; its latest run is exported unless `run` names another. */
    workspace?: string;
    /** A finished audit-result.json, exported on its own. */
    input?: string;
    run?: string;
    /** Where to write the PDF (default: audit-report.pdf in the run folder, or beside `input`). */
    out?: string;
    paper?: PaperSize;
    log?: (message: string) => Promise<void>;
    /** Directory holding the built UI; defaults to the one shipped with the package. */
    uiDir?: string;
}

async function readable(file: string): Promise<boolean> {
    try {
        await access(file, constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

/** Exports a finished run (or a lone audit-result.json) to PDF and returns the file's path. */
export async function exportAuditPdf(options: ExportOptions): Promise<string> {
    let source: { workspace: string } | { input: string };
    let runId: string | undefined;
    let defaultOut: string;
    if (options.input !== undefined) {
        if (options.run !== undefined)
            throw new Error('--run picks a run in a workspace; it cannot be used with --input');
        if (!(await readable(options.input))) throw new Error(`${options.input} does not exist or is not readable`);
        source = { input: options.input };
        defaultOut = path.join(path.dirname(options.input), AUDIT_REPORT_PDF);
    } else {
        const workspace = options.workspace;
        if (workspace === undefined) throw new Error('Pass a workspace or an audit-result.json to export');
        const runs = await listRuns(workspace);
        runId = options.run ?? runs[0];
        if (!runId) throw new Error(`${workspace} has no audit runs; run prepare and finalize first`);
        if (!runs.includes(runId)) throw new Error(`${workspace} has no run ${runId}`);
        const dir = runDir(workspace, runId);
        if (!(await readable(path.join(dir, 'audit-result.json'))))
            throw new Error(`Run ${runId} has no audit-result.json yet; run finalize first`);
        source = { workspace };
        defaultOut = path.join(dir, AUDIT_REPORT_PDF);
    }

    const { startServer } = await import('./server');
    // Port 0: the OS picks a free port, so an open dashboard on 8787 is never in the way.
    const server = await startServer({ ...source, uiDir: options.uiDir, port: 0, host: '127.0.0.1' });
    try {
        const pdf = await renderAuditPdf(printUrl(server.url, runId), { paper: options.paper, log: options.log });
        const out = path.resolve(options.out ?? defaultOut);
        await mkdir(path.dirname(out), { recursive: true });
        await writeFile(out, pdf);
        return out;
    } finally {
        server.close();
    }
}
