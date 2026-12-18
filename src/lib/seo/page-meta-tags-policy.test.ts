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
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    acquirePageMetaTagsDeadline,
    getPageMetaTagsRemainingMs,
    getPageMetaTagsSignal,
    getPageMetaTagsTimeoutMs,
    isPageMetaTagsRequest,
} from './page-meta-tags-policy';

const base = 'https://api.example/site/shopper-seo/v1/organizations/f_ecom_test_001';
afterEach(() => vi.useRealTimers());
describe('PMT request policy', () => {
    it('shares one timer across owners, retains the absolute budget and releases idempotently', async () => {
        vi.useFakeTimers();
        const context = {};
        const first = acquirePageMetaTagsDeadline(context, 1500);
        const second = acquirePageMetaTagsDeadline(context, 9000);
        expect(first.signal).toBe(second.signal);
        expect(vi.getTimerCount()).toBe(1);
        first.release();
        first.release();
        expect(vi.getTimerCount()).toBe(1);
        second.release();
        expect(vi.getTimerCount()).toBe(0);
        expect(getPageMetaTagsSignal(context)).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1000);
        const resumed = acquirePageMetaTagsDeadline(context, 9000);
        expect(getPageMetaTagsRemainingMs(context)).toBe(500);
        await vi.advanceTimersByTimeAsync(500);
        expect(resumed.signal.aborted).toBe(true);
        expect(resumed.signal.reason).toMatchObject({ name: 'TimeoutError' });
        resumed.release();
        expect(vi.getTimerCount()).toBe(0);
    });
    it('does not abort a successfully released scope later or extend an expired deadline', async () => {
        vi.useFakeTimers();
        const context = {};
        const completed = acquirePageMetaTagsDeadline(context);
        completed.release();
        await vi.advanceTimersByTimeAsync(2000);
        expect(completed.signal.aborted).toBe(false);
        const late = acquirePageMetaTagsDeadline(context);
        expect(late.signal.aborted).toBe(true);
        expect(getPageMetaTagsRemainingMs(context)).toBe(0);
        late.release();
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
        'home',
        'product_detail',
        'product_listing',
        'content_detail',
        'content_listing',
    ])('matches %s', (scope) => {
        expect(isPageMetaTagsRequest(`${base}/page-meta-tags/${scope}?siteId=RefArch`)).toBe(true);
    });
    it.each([
        `${base}/url-mapping`,
        `${base}/page-meta-tags/custom`,
        'invalid',
        `https://api.example/products?q=${base}/page-meta-tags/home`,
    ])('does not classify unrelated URL %s as metadata', (url) => {
        expect(isPageMetaTagsRequest(url)).toBe(false);
    });
    it.each([
        undefined,
        0,
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
    ])('uses the default for invalid timeout %s', (value) => {
        expect(getPageMetaTagsTimeoutMs(value)).toBe(1500);
    });
    it('accepts a positive integer budget', () => expect(getPageMetaTagsTimeoutMs(750)).toBe(750));
});
