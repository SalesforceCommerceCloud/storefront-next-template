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

import { RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AuthTokenInvalidError } from '@/scapi';
import { getDeferredPageIdentity, loadPageSeo } from './page-meta-tags.server';
import { suppressGeneratedSchema } from './page-meta-tags';
import { getPageMetaTagsRemainingMs } from './page-meta-tags-policy';
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), enabled: true, mapped: true }));
vi.mock('@/lib/api/shopper-seo.server', () => ({ getPageMetaTags: mocks.fetch }));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({ getTranslation: () => ({ t: () => 'Store' }) }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: () => ({
        features: {
            pageMetaTags: {
                enabled: mocks.enabled,
                pageDesignerContentIds: mocks.mapped ? { 'preview-override': 'verified-content' } : {},
            },
        },
    }),
}));
let context = new RouterContextProvider();
const legacyTags = [{ id: 'description', type: 'name', value: 'Legacy' }];
const defaults = { title: 'Default', description: 'Default description' };
function success(data: Array<{ id: string; type: string; value: string }> = []) {
    return { status: 'success', result: { scope: 'home', locale: 'en-US', data } };
}
beforeEach(() => {
    vi.clearAllMocks();
    context = new RouterContextProvider();
    mocks.enabled = true;
    mocks.mapped = true;
    mocks.fetch.mockResolvedValue(success());
});
afterEach(() => vi.useRealTimers());
describe('server page metadata', () => {
    test.each([
        [true, false],
        [true, true],
        [false, false],
        [false, true],
    ])('keeps ordinary deferred errors local with mapping=%s and late=%s', async (mapped, late) => {
        vi.useFakeTimers();
        mocks.mapped = mapped;
        let fail!: (error: unknown) => void;
        const page = new Promise<{ id: string }>((_resolve, reject) => {
            fail = reject;
        });
        const result = loadPageSeo(context, { defaults, page: getDeferredPageIdentity(page) });
        if (late) await vi.advanceTimersByTimeAsync(1500);
        const error = new Error('Optional page failed');
        fail(error);
        expect((await result).meta).toContainEqual({ title: 'Default | Store' });
        await expect(page).rejects.toBe(error);
        expect(mocks.fetch).not.toHaveBeenCalled();
    });
    test.each([
        new AuthTokenInvalidError(),
        new Response(null, { status: 404 }),
    ])('preserves deferred auth and explicit route errors before expiry', async (error) => {
        const page = Promise.resolve().then(() => {
            // oxlint-disable-next-line typescript/only-throw-error -- React Router uses thrown Response objects for route control flow.
            throw error;
        });
        await expect(loadPageSeo(context, { defaults, page: getDeferredPageIdentity(page) })).rejects.toBe(error);
        await expect(page).rejects.toBe(error);
    });

    test('bounds the wait for a page and skips even a mapped page resolving after expiry', async () => {
        vi.useFakeTimers();
        let finish!: (value: { id: string }) => void;
        const page = new Promise<{ id: string }>((resolve) => {
            finish = resolve;
        });
        const result = loadPageSeo(context, { defaults, page });
        await vi.advanceTimersByTimeAsync(1500);
        expect((await result).meta).toContainEqual({ title: 'Default | Store' });
        finish({ id: 'preview-override' });
        expect(await page).toEqual({ id: 'preview-override' });
        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.fetch).not.toHaveBeenCalled();
    });
    test('gives a mapped fetch only the remaining enrichment budget', async () => {
        vi.useFakeTimers();
        let finish!: (value: { id: string }) => void;
        const page = new Promise<{ id: string }>((resolve) => {
            finish = resolve;
        });
        mocks.fetch.mockImplementation(() => {
            expect(getPageMetaTagsRemainingMs(context)).toBe(500);
            return Promise.resolve(success([{ id: 'title', type: 'title', value: 'Mapped' }]));
        });
        const result = loadPageSeo(context, { defaults, page });
        await vi.advanceTimersByTimeAsync(1000);
        finish({ id: 'preview-override' });
        expect((await result).meta).toContainEqual({ title: 'Mapped' });
        expect(vi.getTimerCount()).toBe(0);
    });
    test('preserves a late page auth rejection on the original page promise', async () => {
        vi.useFakeTimers();
        let fail!: (error: unknown) => void;
        const page = new Promise<{ id: string }>((_resolve, reject) => {
            fail = reject;
        });
        const result = loadPageSeo(context, { defaults, page });
        await vi.advanceTimersByTimeAsync(1500);
        await result;
        const error = new AuthTokenInvalidError();
        fail(error);
        await expect(page).rejects.toBe(error);
        expect(mocks.fetch).not.toHaveBeenCalled();
    });
    test('disabled SEO makes no request and does not wait for a deferred PD envelope', async () => {
        mocks.enabled = false;
        const result = await loadPageSeo(context, {
            defaults,
            target: { scope: 'home' },
            page: new Promise(() => {}),
            legacyTags,
        });
        expect(mocks.fetch).not.toHaveBeenCalled();
        expect(result.primarySource).toBe('legacy');
    });
    test('primary empty success suppresses legacy fallback', async () => {
        const result = await loadPageSeo(context, {
            defaults,
            target: { scope: 'product_detail', productId: 'p' },
            legacyTags,
        });
        expect(result.primarySource).toBe('generic');
        expect(result.meta).toContainEqual({ name: 'description', content: 'Default description' });
        expect(result.meta).not.toContainEqual({ name: 'description', content: 'Legacy' });
    });
    test.each(['unavailable', 'disabled'])('uses legacy only when generic is %s', async (status) => {
        mocks.fetch.mockResolvedValue({ status });
        const result = await loadPageSeo(context, {
            defaults,
            target: { scope: 'product_detail', productId: 'p' },
            legacyTags,
        });
        expect(result.primarySource).toBe('legacy');
        expect(result.meta).toContainEqual({ name: 'description', content: 'Legacy' });
    });
    test('calls resolved preview ID, preserving nested component promises and source priority', async () => {
        let resolvePage!: (page: { id: string; componentData: Promise<unknown> }) => void;
        const page = new Promise<{ id: string; componentData: Promise<unknown> }>((resolve) => {
            resolvePage = resolve;
        });
        mocks.fetch.mockImplementation((_context, target) =>
            Promise.resolve(
                success([
                    { id: 'description', type: 'name', value: target.scope === 'home' ? 'Primary' : 'Designer' },
                    { id: 'designer-only', type: 'name', value: 'Retained' },
                ])
            )
        );
        const resultPromise = loadPageSeo(context, { defaults, target: { scope: 'home' }, page });
        expect(mocks.fetch).toHaveBeenCalledTimes(1);
        resolvePage({ id: 'preview-override', componentData: new Promise(() => {}) });
        const result = await resultPromise;
        expect(mocks.fetch).toHaveBeenNthCalledWith(2, context, {
            scope: 'content_detail',
            contentId: 'verified-content',
        });
        expect(result.meta.filter((tag) => 'name' in tag && tag.name === 'description')).toEqual([
            { name: 'description', content: 'Primary' },
        ]);
    });
    test('does not guess a backing content ID from an unmapped Page Designer ID', async () => {
        await loadPageSeo(context, { defaults, page: { id: 'unverified-page' } });
        expect(mocks.fetch).not.toHaveBeenCalled();
    });
    test('does not fetch a missing PD page or a duplicate content target', async () => {
        await loadPageSeo(context, { defaults, page: null });
        expect(mocks.fetch).not.toHaveBeenCalled();
        await loadPageSeo(context, {
            defaults,
            target: { scope: 'content_detail', contentId: 'about' },
            page: { id: 'about' },
        });
        expect(mocks.fetch).toHaveBeenCalledTimes(1);
    });
    test('cleans a pending identity wait even when an independent metadata auth failure exits early', async () => {
        vi.useFakeTimers();
        const error = new AuthTokenInvalidError();
        mocks.fetch.mockRejectedValueOnce(error);
        const page = new Promise<never>(() => {});
        await expect(loadPageSeo(context, { defaults, target: { scope: 'home' }, page })).rejects.toBe(error);
        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(1500);
        expect(vi.getTimerCount()).toBe(0);
    });
    test('propagates auth recovery and critical PD errors unchanged', async () => {
        const error = new AuthTokenInvalidError();
        mocks.fetch.mockRejectedValueOnce(error);
        await expect(loadPageSeo(context, { defaults, target: { scope: 'home' } })).rejects.toBe(error);
        const pageError = new Error('PD failed');
        await expect(loadPageSeo(context, { defaults, page: Promise.reject(pageError) })).rejects.toBe(pageError);
    });
    test('preserves merchant graph and removes only generated types it owns', async () => {
        const merchant = {
            '@context': 'https://schema.org',
            '@graph': [{ '@type': 'Product', name: 'Merchant' }, { '@type': 'BreadcrumbList' }],
        };
        mocks.fetch.mockResolvedValue(success([{ id: 'graph', type: 'jsonld', value: JSON.stringify(merchant) }]));
        const result = await loadPageSeo(context, { defaults, target: { scope: 'home' } });
        expect(result.jsonLd).toEqual([{ id: 'graph', data: merchant }]);
        expect(suppressGeneratedSchema({ '@type': 'Product' }, result.merchantSchemaTypes)).toBeNull();
        expect(
            suppressGeneratedSchema(
                {
                    '@type': 'CollectionPage',
                    breadcrumb: { '@type': 'BreadcrumbList' },
                    mainEntity: { '@type': 'ItemList' },
                },
                result.merchantSchemaTypes
            )
        ).toEqual({ '@type': 'CollectionPage', mainEntity: { '@type': 'ItemList' } });
    });
});
