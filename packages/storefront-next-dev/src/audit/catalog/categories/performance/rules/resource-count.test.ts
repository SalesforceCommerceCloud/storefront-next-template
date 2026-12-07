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
import { describe, expect, it } from 'vitest';
import { runRule } from '../../../../__fixtures__/archive';
import resourceCount, { dataSchema } from './resource-count';

const ORIGIN = 'https://shop.test';
const ARTIFACT = 'runs/mobile-cold-1/devtoolslog.json';
const request = (requestId: string, url: string, type = 'Other', extra = {}) => ({
    method: 'Network.requestWillBeSent',
    params: { requestId, request: { url }, type, ...extra },
});
const response = (requestId: string, status = 200) => ({
    method: 'Network.responseReceived',
    params: { requestId, response: { status } },
});
const finished = (requestId: string) => ({ method: 'Network.loadingFinished', params: { requestId } });
const failed = (requestId: string, errorText: string, canceled = false) => ({
    method: 'Network.loadingFailed',
    params: { requestId, errorText, canceled },
});
const archive = (events: unknown) => ({
    'summary-lcp.json': {
        cells: [
            { formFactor: 'desktop', cacheState: 'cold', median: { runId: 'desktop-cold-1' } },
            { formFactor: 'mobile', cacheState: 'cold', median: { runId: 'mobile-cold-1' } },
        ],
    },
    [ARTIFACT]: events,
});
const document = [request('document', `${ORIGIN}/`, 'Document'), response('document'), finished('document')];

describe('performance/resource-count', () => {
    it('counts every resource type and origin, including documents and cached responses', async () => {
        const types = ['Document', 'Script', 'Stylesheet', 'Image', 'Font', 'Fetch', 'XHR', 'Media', 'Other'];
        const events = types.flatMap((type, index) => [
            request(`${index}`, `${index % 2 ? 'https://cdn.test' : ORIGIN}/${type}`, type),
            response(`${index}`, type === 'Image' ? 304 : 200),
            finished(`${index}`),
        ]);
        const result = await runRule(resourceCount, { home: archive(events) });
        expect(dataSchema.parse(result.data).pages[0]).toMatchObject({
            total: 9,
            uniqueUrls: 9,
            scripts: 1,
            types: Object.fromEntries(types.map((type) => [type, 1])),
            sameOrigin: 5,
            crossOrigin: 4,
            failed: 0,
            canceled: 0,
            unfinished: 0,
        });
        expect(result.decision?.status).toBe('pass');
    });

    it.each([
        { attempts: 200, status: 'pass' },
        { attempts: 249, status: 'pass' },
        { attempts: 250, status: 'fail' },
    ])('reports $status for $attempts request attempts, independently of bytes', async ({ attempts, status }) => {
        const events = Array.from({ length: attempts }, (_, index) => [
            request(`${index}`, `${ORIGIN}/${index}`, index === 0 ? 'Document' : 'Script'),
            response(`${index}`),
            finished(`${index}`),
        ]).flat();
        const result = await runRule(resourceCount, { home: archive(events) });
        expect(result.decision?.status).toBe(status);
        if (status === 'fail') expect(result.decision?.severity).toBe('low');
        expect(result.data.budget).toBe(249);
        expect(result.data.pages[0]?.total).toBe(attempts);
        expect(result.decision?.summary).toContain('249-request advisory');
        expect(result.decision?.evidence[0]).toMatchObject({ page: 'home', artifact: ARTIFACT });
    });

    it('retains redirects, repeats and failures without responses and cites source events', async () => {
        const events = [
            request('doc', `${ORIGIN}/old`, 'Document'),
            request('doc', `${ORIGIN}/`, 'Document', { redirectResponse: { status: 301 } }),
            response('doc'),
            finished('doc'),
            request('first', `${ORIGIN}/repeat.js`, 'Script'),
            response('first', 404),
            finished('first'),
            request('second', `${ORIGIN}/repeat.js`, 'Script'),
            response('second'),
            finished('second'),
            request('dns', 'https://vendor.test/missing.js', 'Script'),
            failed('dns', 'net::ERR_NAME_NOT_RESOLVED'),
            request('cancel', `${ORIGIN}/canceled.png`, 'Image'),
            failed('cancel', 'net::ERR_ABORTED', true),
            request('pending', `${ORIGIN}/pending`, 'Fetch'),
            request('inline', 'data:image/png;base64,abc', 'Image'),
            finished('inline'),
        ];
        const result = await runRule(resourceCount, { home: archive(events) });
        expect(result.data.pages[0]).toMatchObject({
            total: 7,
            uniqueUrls: 6,
            scripts: 3,
            types: { Document: 2, Script: 3, Image: 1, Fetch: 1 },
            sameOrigin: 6,
            crossOrigin: 1,
            failed: 2,
            canceled: 1,
            unfinished: 1,
        });
        expect(result.decision).toMatchObject({ status: 'fail', severity: 'low' });
        expect(result.decision?.evidence.slice(1)).toEqual([
            {
                type: 'playhouse',
                page: 'home',
                artifact: ARTIFACT,
                pointer: '/5/params/response/status',
                value: 'https://shop.test/repeat.js returned HTTP 404',
            },
            {
                type: 'playhouse',
                page: 'home',
                artifact: ARTIFACT,
                pointer: '/11/params/errorText',
                value: 'https://vendor.test/missing.js failed: net::ERR_NAME_NOT_RESOLVED',
            },
        ]);
        expect(events[5]?.params).toMatchObject({ response: { status: 404 } });
        expect(events[11]?.params).toMatchObject({ errorText: 'net::ERR_NAME_NOT_RESOLVED' });
    });

    it('keeps CDP sessions separate and updates missing types from responses', async () => {
        const events = [
            ...document,
            { ...request('shared', `${ORIGIN}/a`), sessionId: 'a' },
            { ...request('shared', 'https://cdn.test/b'), sessionId: 'b' },
            { ...response('shared'), sessionId: 'a', params: { ...response('shared').params, type: 'Script' } },
            { ...finished('shared'), sessionId: 'a' },
            { ...failed('shared', 'net::ERR_FAILED'), sessionId: 'b' },
        ];
        const result = await runRule(resourceCount, { home: archive(events) });
        expect(result.data.pages[0]).toMatchObject({
            total: 3,
            scripts: 1,
            types: { Document: 1, Script: 1, Other: 1 },
            failed: 1,
            unfinished: 0,
        });
    });

    it('marks missing, malformed and empty evidence as coverage gaps instead of zero-count passes', async () => {
        const result = await runRule(resourceCount, {
            home: {},
            plp: archive(undefined),
            pdp: archive('{invalid json'),
            empty: archive([]),
            malformed: archive([{ method: 'Network.requestWillBeSent', params: { requestId: 'bad' } }]),
            nonnetwork: archive([request('inline', 'data:text/plain,hello', 'Document')]),
        });
        expect(result.data.pages).toEqual([]);
        expect(result.data.skipped.map((page) => page.page)).toEqual([
            'home',
            'plp',
            'pdp',
            'empty',
            'malformed',
            'nonnetwork',
        ]);
        expect(result.decision?.status).toBe('not-verified');
        expect(result.data.skipped.find((page) => page.page === 'plp')?.reason).toContain(ARTIFACT);
    });

    it('keeps measured pages and reports partial coverage when another page has no capture', async () => {
        const result = await runRule(resourceCount, { home: archive(document), plp: archive(undefined) });
        expect(result.data.pages[0]?.total).toBe(1);
        expect(result.data.skipped).toHaveLength(1);
        expect(result.decision?.status).toBe('not-verified');
    });

    it('separates cancellations and unfinished requests from transport failures', async () => {
        const result = await runRule(resourceCount, {
            home: archive([
                ...document,
                request('canceled', `${ORIGIN}/canceled`, 'Fetch'),
                failed('canceled', 'net::ERR_ABORTED'),
                request('pending', `${ORIGIN}/pending`, 'XHR'),
                { method: 'Page.loadEventFired', params: { timestamp: 42 } },
            ]),
        });
        expect(result.data.pages[0]).toMatchObject({ total: 3, failed: 0, canceled: 1, unfinished: 1 });
        expect(result.decision?.status).toBe('pass');
    });
    it('counts full URLs in memory but removes credentials, queries and fragments from persisted evidence', async () => {
        const result = await runRule(resourceCount, {
            home: archive([
                ...document,
                request('one', 'https://user:password@vendor.test/pixel?token=secret#fragment', 'Script'),
                failed('one', 'net::ERR_FAILED'),
                request('two', 'https://user:password@vendor.test/pixel?token=different#fragment', 'Script'),
                response('two', 503),
                finished('two'),
            ]),
        });
        expect(result.data.pages[0]).toMatchObject({ total: 3, uniqueUrls: 3, failed: 2 });
        const persisted = JSON.stringify(result);
        for (const secret of ['user:', 'password', '?token', 'secret', 'different', '#fragment']) {
            expect(persisted).not.toContain(secret);
        }
        expect(result.data.pages[0]?.failures.map((item) => item.url)).toEqual([
            'https://vendor.test/pixel',
            'https://vendor.test/pixel',
        ]);
    });
});
