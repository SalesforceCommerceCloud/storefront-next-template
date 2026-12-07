---
id: performance/resource-count
title: Per-Page Resource Requests
severity: low
appliesTo: [home, plp, pdp]
inputs: [playhouse.summary, playhouse.devtoolslog]
---

## Intent
Warn when a measured page exceeds 249 HTTP(S) request attempts or records failed requests. This is an engineering advisory, not a Google resource limit or a prediction of indexing success. The document, scripts, stylesheets, images, fonts, media, fetches and other resource types all count.

## Inspect
Read the mobile cold-cache median run selected by `summary-lcp.json`, then its `runs/<runId>/devtoolslog.json`. Count `Network.requestWillBeSent` attempts, including redirects and repeated URLs. Keep HTTP errors and `Network.loadingFailed` attempts, even without a response: HAR conversion can omit transport failures. Report resource types, script count, unique URLs and origins relative to the requested page's origin. Same-origin does not establish ownership of a resource.

## Evaluate
250 or more attempts or any recorded HTTP/transport failure produces a low-severity advisory. Optional third-party failures do not establish a rendering or indexing failure. Canceled and unfinished requests are reported separately. Missing, malformed or empty captures are not verified. Only the captured navigation window is covered; later interactions, other consent states, viewports and cache conditions need separate measurements.

## Evidence
Each measured page names its raw DevToolsLog artifact with totals and script count. Up to five failures per page cite the exact response-status or transport-error event. Persisted URLs omit credentials, query strings and fragments. Counts represent attempts, not the number of JavaScript chunks in the whole build.

## Remediation
Review the request breakdown and failure causes. Reduce unnecessary startup requests and consolidate small JavaScript chunks where measurements justify the byte and performance tradeoffs. Fix required resource failures, then remeasure representative home, category and product pages. Preserve byte and performance budgets alongside request counts.

## Examples
Pages with 200 or 249 captured attempts and no failures pass this advisory. A page with 250 attempts receives a low-severity finding. A failed optional analytics request is reported without declaring the storefront unindexable.
