import { i as runDir, r as listRuns } from "./runs.js";
import { n as ensureBrowser } from "./playhouse.js";
import { constants } from "node:fs";
import path from "node:path";
import { access, mkdir, writeFile } from "node:fs/promises";

//#region src/audit/export.ts
/**
* PDF export of a finished audit. The dashboard's print view (`/?print=1`) lays the whole report out as one
* document; Chromium, the same one `prepare` uses for Playhouse, prints it. The CLI command and the dashboard's
* Export PDF button both go through {@link renderAuditPdf}, so they produce the same file.
*
* Environment variables:
* - `PLAYHOUSE_CHROME_PATH` (optional): a Chromium or Chrome executable to print with instead of the one Playwright
*   manages, e.g. `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. Read by `ensureBrowser`.
*/
const PAPER_SIZES = ["letter", "a4"];
/** The PDF's file name inside a run folder (or beside a lone audit-result.json). */
const AUDIT_REPORT_PDF = "audit-report.pdf";
/** How long the print view may take to load the result and lay itself out. */
const RENDER_TIMEOUT_MS = 6e4;
/** The print view sets this attribute on <html> to `ready`, or to `error` with the reason in PRINT_ERROR_ATTRIBUTE. */
const PRINT_STATE_ATTRIBUTE = "data-print-state";
const PRINT_ERROR_ATTRIBUTE = "data-print-error";
const FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 0.6in;font-family:'Salesforce Sans',Arial,sans-serif;font-size:7.5pt;color:#5c5c5c;display:flex;justify-content:space-between;align-items:center;">
  <span class="title"></span>
  <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
</div>`;
/**
* Prints the dashboard page at `url` (a `/?print=1` address on a running audit server) to PDF. Chromium may only
* load that server's own origin; every other request is aborted.
*/
async function renderAuditPdf(url, { paper = "letter", log } = {}) {
	const executablePath = await ensureBrowser(log ?? (() => Promise.resolve()));
	const { chromium } = await import("playwright-core");
	const browser = await chromium.launch({
		executablePath,
		headless: true
	});
	try {
		const page = await (await browser.newContext({ viewport: {
			width: 1100,
			height: 1400
		} })).newPage();
		const { origin } = new URL(url);
		await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
		await page.goto(url, {
			waitUntil: "load",
			timeout: RENDER_TIMEOUT_MS
		});
		await page.waitForSelector(`html[${PRINT_STATE_ATTRIBUTE}]`, {
			state: "attached",
			timeout: RENDER_TIMEOUT_MS
		});
		if (await page.getAttribute("html", PRINT_STATE_ATTRIBUTE) !== "ready") {
			const reason = await page.getAttribute("html", PRINT_ERROR_ATTRIBUTE) ?? "unknown error";
			throw new Error(`The report could not be rendered for printing: ${reason}`);
		}
		await page.emulateMedia({ media: "screen" });
		await page.waitForLoadState("networkidle", { timeout: RENDER_TIMEOUT_MS });
		const pdf = await page.pdf({
			format: paper === "a4" ? "A4" : "Letter",
			printBackground: true,
			displayHeaderFooter: true,
			headerTemplate: "<span></span>",
			footerTemplate: FOOTER_TEMPLATE,
			margin: {
				top: "0.55in",
				bottom: "0.6in",
				left: "0.5in",
				right: "0.5in"
			}
		});
		return new Uint8Array(pdf);
	} finally {
		await browser.close().catch(() => void 0);
	}
}
/** The print view's address for a run on a server at `origin`. A lone audit-result.json has no run id. */
function printUrl(origin, runId) {
	return `${origin}/?print=1${runId ? `&run=${encodeURIComponent(runId)}` : ""}`;
}
async function readable(file) {
	try {
		await access(file, constants.R_OK);
		return true;
	} catch {
		return false;
	}
}
/** Exports a finished run (or a lone audit-result.json) to PDF and returns the file's path. */
async function exportAuditPdf(options) {
	let source;
	let runId;
	let defaultOut;
	if (options.input !== void 0) {
		if (options.run !== void 0) throw new Error("--run picks a run in a workspace; it cannot be used with --input");
		if (!await readable(options.input)) throw new Error(`${options.input} does not exist or is not readable`);
		source = { input: options.input };
		defaultOut = path.join(path.dirname(options.input), AUDIT_REPORT_PDF);
	} else {
		const workspace = options.workspace;
		if (workspace === void 0) throw new Error("Pass a workspace or an audit-result.json to export");
		const runs = await listRuns(workspace);
		runId = options.run ?? runs[0];
		if (!runId) throw new Error(`${workspace} has no audit runs; run prepare and finalize first`);
		if (!runs.includes(runId)) throw new Error(`${workspace} has no run ${runId}`);
		const dir = runDir(workspace, runId);
		if (!await readable(path.join(dir, "audit-result.json"))) throw new Error(`Run ${runId} has no audit-result.json yet; run finalize first`);
		source = { workspace };
		defaultOut = path.join(dir, AUDIT_REPORT_PDF);
	}
	const { startServer } = await import("./server2.js");
	const server = await startServer({
		...source,
		uiDir: options.uiDir,
		port: 0,
		host: "127.0.0.1"
	});
	try {
		const pdf = await renderAuditPdf(printUrl(server.url, runId), {
			paper: options.paper,
			log: options.log
		});
		const out = path.resolve(options.out ?? defaultOut);
		await mkdir(path.dirname(out), { recursive: true });
		await writeFile(out, pdf);
		return out;
	} finally {
		server.close();
	}
}

//#endregion
export { exportAuditPdf as a, PRINT_STATE_ATTRIBUTE as i, PAPER_SIZES as n, printUrl as o, PRINT_ERROR_ATTRIBUTE as r, renderAuditPdf as s, AUDIT_REPORT_PDF as t };