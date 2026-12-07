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
import { z } from 'zod';
import type { PlayhouseArtifactReader } from '../../../../evidence';
import type { PreparedRuleResult, RulePreparationContext } from '../../../../preparation';

// Warn at 250 captured requests; this advisory is not a guaranteed crawler limit.
const REQUEST_BUDGET = 249;
const MAX_FAILURES = 5;
const count = z.number().int().nonnegative();
const summarySchema = z
    .object({
        cells: z.array(
            z
                .object({
                    formFactor: z.string(),
                    cacheState: z.string(),
                    median: z.object({ runId: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i) }).nullish(),
                })
                .passthrough()
        ),
    })
    .passthrough();
const logSchema = z.array(
    z
        .object({
            method: z.string(),
            params: z.unknown(),
            sessionId: z.string().optional(),
        })
        .passthrough()
);
const requestSchema = z.object({
    requestId: z.string(),
    request: z.object({ url: z.url() }),
    type: z.string().optional(),
    redirectResponse: z.object({ status: z.number() }).optional(),
});
const responseSchema = z.object({
    requestId: z.string(),
    type: z.string().optional(),
    response: z.object({ status: z.number() }),
});
const terminalSchema = z.object({ requestId: z.string() });
const failureSchema = terminalSchema.extend({ errorText: z.string(), canceled: z.boolean().optional() });
const pageSchema = z
    .object({
        page: z.string(),
        runId: z.string(),
        artifact: z.string(),
        targetOrigin: z.string(),
        total: count,
        uniqueUrls: count,
        scripts: count,
        types: z.record(z.string(), count),
        sameOrigin: count,
        crossOrigin: count,
        failed: count,
        canceled: count,
        unfinished: count,
        failures: z.array(z.object({ url: z.string(), pointer: z.string(), detail: z.string() }).strict()),
    })
    .strict();
export const dataSchema = z
    .object({
        budget: count,
        cell: z.literal('mobile-cold'),
        pages: z.array(pageSchema),
        skipped: z.array(z.object({ page: z.string(), reason: z.string() }).strict()),
    })
    .strict();
type Data = z.infer<typeof dataSchema>;
type Page = z.infer<typeof pageSchema>;
type Event = z.infer<typeof logSchema>[number];
type Attempt = {
    url: string;
    type: string;
    status: number | null;
    responseIndex: number;
    error: string | null;
    failureIndex: number;
    state: 'unfinished' | 'finished' | 'failed' | 'canceled';
};

function key(event: Event, requestId: string): string {
    return JSON.stringify([event.sessionId ?? '', requestId]);
}

function startRequest(event: Event, active: Map<string, Attempt>, attempts: Attempt[]): void {
    const params = requestSchema.parse(event.params);
    const id = key(event, params.requestId);
    const previous = active.get(id);
    if (previous && params.redirectResponse) {
        previous.status = params.redirectResponse.status;
        previous.state = 'finished';
    }
    const url = new URL(params.request.url);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        active.delete(id);
        return;
    }
    const attempt: Attempt = {
        url: params.request.url,
        type: params.type ?? 'Other',
        status: null,
        responseIndex: -1,
        error: null,
        failureIndex: -1,
        state: 'unfinished',
    };
    attempts.push(attempt);
    active.set(id, attempt);
}

function receiveResponse(event: Event, active: Map<string, Attempt>, index: number): void {
    const params = responseSchema.parse(event.params);
    const attempt = active.get(key(event, params.requestId));
    if (!attempt) return;
    attempt.status = params.response.status;
    attempt.responseIndex = index;
    if (params.type) attempt.type = params.type;
}

function failRequest(event: Event, active: Map<string, Attempt>, index: number): void {
    const params = failureSchema.parse(event.params);
    const attempt = active.get(key(event, params.requestId));
    if (!attempt) return;
    attempt.error = params.errorText;
    attempt.failureIndex = index;
    attempt.state = params.canceled || params.errorText === 'net::ERR_ABORTED' ? 'canceled' : 'failed';
}

function collectAttempts(events: Event[]): Attempt[] {
    const attempts: Attempt[] = [];
    const active = new Map<string, Attempt>();
    for (const [index, event] of events.entries()) {
        switch (event.method) {
            case 'Network.requestWillBeSent':
                startRequest(event, active, attempts);
                break;
            case 'Network.responseReceived':
                receiveResponse(event, active, index);
                break;
            case 'Network.loadingFailed':
                failRequest(event, active, index);
                break;
            case 'Network.loadingFinished': {
                const params = terminalSchema.parse(event.params);
                const attempt = active.get(key(event, params.requestId));
                if (attempt) attempt.state = 'finished';
                break;
            }
        }
    }
    return attempts;
}

function failed(attempt: Attempt): boolean {
    return (attempt.status ?? 0) >= 400 || attempt.state === 'failed';
}

function failure(attempt: Attempt): Page['failures'][number] {
    const url = new URL(attempt.url);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    const label = url.toString();
    if ((attempt.status ?? 0) >= 400) {
        return {
            url: label,
            pointer: `/${attempt.responseIndex}/params/response/status`,
            detail: `${label} returned HTTP ${attempt.status}`,
        };
    }
    const error = attempt.error?.match(/^net::ERR_[A-Z_0-9]+$/)?.[0] ?? 'transport error';
    return {
        url: label,
        pointer: `/${attempt.failureIndex}/params/errorText`,
        detail: `${label} failed: ${error}`,
    };
}

function measure(attempts: Attempt[], origin: string) {
    const byType = new Map<string, number>();
    for (const attempt of attempts) byType.set(attempt.type, (byType.get(attempt.type) ?? 0) + 1);
    const types = Object.fromEntries(byType);
    const sameOrigin = attempts.filter((attempt) => new URL(attempt.url).origin === origin).length;
    const failures = attempts.filter(failed);
    return {
        targetOrigin: origin,
        total: attempts.length,
        uniqueUrls: new Set(attempts.map((item) => item.url)).size,
        scripts: types.Script ?? 0,
        types,
        sameOrigin,
        crossOrigin: attempts.length - sameOrigin,
        failed: failures.length,
        canceled: attempts.filter((item) => item.state === 'canceled').length,
        unfinished: attempts.filter((item) => item.state === 'unfinished').length,
        failures: failures.slice(0, MAX_FAILURES).map(failure),
    };
}

async function readPage(
    page: { label: string; url: string },
    playhouse: PlayhouseArtifactReader
): Promise<Page | { reason: string }> {
    let artifact = 'summary-lcp.json';
    try {
        const summary = await playhouse.readJson(page.label, artifact, summarySchema);
        const runId = summary?.cells.find((cell) => cell.formFactor === 'mobile' && cell.cacheState === 'cold')?.median
            ?.runId;
        if (!runId) return { reason: 'summary-lcp.json has no mobile cold-cache median run.' };
        artifact = `runs/${runId}/devtoolslog.json`;
        const events = await playhouse.readJson(page.label, artifact, logSchema);
        if (!events?.length) return { reason: `${artifact} is missing or empty; re-run collection.` };
        const attempts = collectAttempts(events);
        if (!attempts.some((attempt) => attempt.type === 'Document')) {
            return { reason: `${artifact} has no HTTP(S) document request; re-run collection.` };
        }
        return { page: page.label, runId, artifact, ...measure(attempts, new URL(page.url).origin) };
    } catch {
        return { reason: `${artifact} is malformed or unreadable; re-run collection.` };
    }
}

function evidence(page: Page) {
    return {
        type: 'playhouse' as const,
        page: page.page,
        artifact: page.artifact,
        value:
            `${page.total} HTTP(S) request attempts, ${page.uniqueUrls} unique URLs, ` +
            `${page.scripts} scripts, ${page.failed} failed (${REQUEST_BUDGET}-request advisory)`,
    };
}

/** Report captured navigation requests without equating their count with a crawler limit. */
export default async function resourceCount({
    pages,
    playhouse,
}: RulePreparationContext): Promise<PreparedRuleResult<Data>> {
    const data: Data = { budget: REQUEST_BUDGET, cell: 'mobile-cold', pages: [], skipped: [] };
    for (const page of pages) {
        const measured = await readPage(page, playhouse);
        if ('reason' in measured) data.skipped.push({ page: page.label, reason: measured.reason });
        else data.pages.push(measured);
    }
    const warnings = data.pages.filter((page) => page.total > REQUEST_BUDGET || page.failed > 0);
    if (warnings.length) {
        return {
            data,
            decision: {
                status: 'fail',
                severity: 'low',
                summary:
                    'High request counts can leave required resources unloaded during crawler rendering. ' +
                    'Missing JavaScript or stylesheets can prevent page content from rendering, ' +
                    'putting search indexing and SEO at risk. ' +
                    `Review the ${REQUEST_BUDGET}-request advisory or recorded request failures on ` +
                    `${warnings.map((page) => `${page.page} (${page.total} attempts, ${page.failed} failed)`).join('; ')}. ` +
                    'Reduce unnecessary requests and verify required resources and rendered content ' +
                    'with Google URL Inspection.',
                evidence: warnings.flatMap((page) => [
                    evidence(page),
                    ...page.failures.map((item) => ({
                        type: 'playhouse' as const,
                        page: page.page,
                        artifact: page.artifact,
                        pointer: item.pointer,
                        value: item.detail,
                    })),
                ]),
            },
        };
    }
    if (!data.pages.length || data.skipped.length) {
        return {
            data,
            decision: {
                status: 'not-verified',
                summary: 'Request-count coverage is incomplete; re-run collection for the skipped pages.',
                evidence: data.pages.map(evidence),
            },
        };
    }
    return {
        data,
        decision: {
            status: 'pass',
            summary: `Captured requests stay within the ${REQUEST_BUDGET}-request advisory with no recorded failures.`,
            evidence: data.pages.map(evidence),
        },
    };
}
