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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { ApiError, AuthTokenInvalidError, defaultQuerySerializer } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { performanceTimerContext } from '@/middlewares/performance-metrics';
import { resolveUrlMapping } from '@/lib/seo/url-mapping.server';
import { getUrlMapping, getPageMetaTags } from './shopper-seo.server';

const { mockConfig, mockGetUrlMapping, mockGetPageMetaTags } = vi.hoisted(() => ({
    mockConfig: {
        features: { pageMetaTags: { enabled: true } },
        commerce: {
            api: {
                shortCode: 'test-code',
                organizationId: 'f_ecom_test_001',
            },
        },
    },
    mockGetUrlMapping: vi.fn(),
    mockGetPageMetaTags: vi.fn(),
}));

vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: vi.fn(() => mockConfig),
}));

vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(() => ({
        shopperSeo: { getUrlMapping: mockGetUrlMapping, getPageMetaTags: mockGetPageMetaTags },
    })),
}));

const API_PATH = '/site/shopper-seo/v1/organizations/f_ecom_test_001/url-mapping';
const DIRECT_BASE_URL = 'https://test-code.api.commercecloud.salesforce.com';
const PROXY_BASE_URL = 'https://scapi-proxy.example.test';
const PERFORMANCE_MARK = 'apiCall.ShopperSeo.getUrlMapping';

function createContext(siteId: string | null = 'RefArch', localeId: string | null = 'en-US') {
    const context = new RouterContextProvider();
    context.set(siteContext, {
        site: siteId ? { id: siteId } : undefined,
        locale: localeId ? { id: localeId } : undefined,
    } as never);
    const performanceTimer = { mark: vi.fn() };
    context.set(performanceTimerContext, performanceTimer as never);
    return { context, performanceTimer };
}

function endpointUrl(baseUrl: string, urlSegment: string): string {
    const query = defaultQuerySerializer({
        siteId: 'RefArch',
        locale: 'en-US',
        urlSegment,
        personalized: 'none',
    });
    return `${baseUrl}${API_PATH}?${query}`;
}

function segmentForLength(baseUrl: string, length: number): string {
    const emptyLength = endpointUrl(baseUrl, '').length;
    return 'a'.repeat(length - emptyLength);
}

function apiError(status: number): ApiError {
    return new ApiError({
        status,
        statusText: 'Error',
        headers: new Headers(),
        body: { type: 'error', title: 'Error', detail: 'Request failed' },
        rawBody: '',
        url: 'https://api.example.test/url-mapping',
        method: 'GET',
    });
}

describe('getUrlMapping', () => {
    const originalProxyHost = process.env.SCAPI_PROXY_HOST;
    const mockCreateApiClients = vi.mocked(createApiClients);

    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.SCAPI_PROXY_HOST;
        mockGetUrlMapping.mockResolvedValue({ data: { resourceType: 'PRODUCT', resourceId: 'product-1' } });
    });

    afterEach(() => {
        if (originalProxyHost === undefined) delete process.env.SCAPI_PROXY_HOST;
        else process.env.SCAPI_PROXY_HOST = originalProxyHost;
    });

    test('calls Shopper SEO once with active site and locale and returns its data', async () => {
        const { context } = createContext();

        const result = await getUrlMapping(context, 'legacy/path');

        expect(mockGetUrlMapping).toHaveBeenCalledTimes(1);
        expect(mockGetUrlMapping).toHaveBeenCalledWith({
            params: {
                query: {
                    urlSegment: 'legacy/path',
                    siteId: 'RefArch',
                    locale: 'en-US',
                    personalized: 'none',
                },
            },
        });
        expect(result).toEqual({ resourceType: 'PRODUCT', resourceId: 'product-1' });
    });

    test.each([
        [
            { resourceType: 'product', resourceId: '25448064M' },
            { resourceType: 'PRODUCT', resourceId: '25448064M' },
        ],
        [
            { resourceType: 'content_asset', resourceSubType: 'standard_content_asset', resourceId: 'about-us' },
            { resourceType: 'CONTENT_ASSET', resourceSubType: 'STANDARD_CONTENT_ASSET', resourceId: 'about-us' },
        ],
        [
            { resourceType: 'category', resourceId: 'womens', destinationUrl: '/womens' },
            { resourceType: 'CATEGORY', resourceId: 'womens', destinationUrl: '/womens' },
        ],
    ])('normalizes lowercase resource types returned by the live API (%o)', async (data, expected) => {
        mockGetUrlMapping.mockResolvedValue({ data });
        const { context } = createContext();

        await expect(getUrlMapping(context, 'legacy/path')).resolves.toEqual(expected);
    });

    test.each([
        [{ resourceId: 'x' }, { resourceId: 'x' }],
        [
            { resourceType: null, resourceSubType: null, resourceId: 'x' },
            { resourceType: null, resourceSubType: null, resourceId: 'x' },
        ],
        [
            { resourceType: 'Product', resourceId: 'x' },
            { resourceType: 'PRODUCT', resourceId: 'x' },
        ],
        [
            { resourceType: 'folder', resourceSubType: 'unknown_sub', resourceId: 'x' },
            { resourceType: 'folder', resourceSubType: 'unknown_sub', resourceId: 'x' },
        ],
        [
            { resourceType: 'content_asset', resourceSubType: 'page_designer_content_asset', resourceId: 'x' },
            { resourceType: 'CONTENT_ASSET', resourceSubType: 'PAGE_DESIGNER_CONTENT_ASSET', resourceId: 'x' },
        ],
    ])('leaves absent and unknown values alone and uppercases known ones (%o)', async (data, expected) => {
        mockGetUrlMapping.mockResolvedValue({ data });
        const { context } = createContext();

        await expect(getUrlMapping(context, 'legacy/path')).resolves.toEqual(expected);
    });

    test('a raw lowercase API mapping resolves to a same-origin redirect instead of a rejection', async () => {
        mockGetUrlMapping.mockResolvedValue({ data: { resourceType: 'product', resourceId: '25448064M' } });
        const { context } = createContext();

        const mapping = await getUrlMapping(context, 'light-hematite-necklace/25448064M.html');
        const outcome = resolveUrlMapping(mapping, {
            requestUrl: new URL('https://shop.example/light-hematite-necklace/25448064M.html'),
            publicOrigin: 'https://shop.example',
            incomingPathname: '/light-hematite-necklace/25448064M.html',
            seoUrlContext: {
                siteId: 'RefArch',
                seoRoutes: { RefArch: { product: { prefix: 'p' }, category: { prefix: 'c', mode: 'id-suffix' } } },
            },
            legacyRoutes: [],
        });

        expect(outcome).toEqual({ type: 'redirect', status: 302, location: '/p/25448064M' });
    });

    test('records only a fixed low-cardinality performance mark', async () => {
        const { context, performanceTimer } = createContext();

        await getUrlMapping(context, 'private/raw/path');

        expect(performanceTimer.mark).toHaveBeenNthCalledWith(1, PERFORMANCE_MARK, 'start');
        expect(performanceTimer.mark).toHaveBeenNthCalledWith(2, PERFORMANCE_MARK, 'end');
        expect(performanceTimer.mark.mock.calls.flat()).not.toContain('private/raw/path');
    });

    test.each([
        ['direct SCAPI', DIRECT_BASE_URL, false],
        ['SCAPI proxy', PROXY_BASE_URL, true],
    ])('accepts a fully serialized %s endpoint of 2047 characters', async (_label, baseUrl, useProxy) => {
        if (useProxy) process.env.SCAPI_PROXY_HOST = baseUrl;
        const { context } = createContext();
        const urlSegment = segmentForLength(baseUrl, 2047);

        expect(endpointUrl(baseUrl, urlSegment)).toHaveLength(2047);
        await expect(getUrlMapping(context, urlSegment)).resolves.toEqual({
            resourceType: 'PRODUCT',
            resourceId: 'product-1',
        });
        expect(mockGetUrlMapping).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['direct SCAPI', DIRECT_BASE_URL, false],
        ['SCAPI proxy', PROXY_BASE_URL, true],
    ])('treats a fully serialized %s endpoint of 2048 characters as a mapping miss', async (_label, baseUrl, useProxy) => {
        if (useProxy) process.env.SCAPI_PROXY_HOST = baseUrl;
        const { context } = createContext();
        const urlSegment = segmentForLength(baseUrl, 2048);

        expect(endpointUrl(baseUrl, urlSegment)).toHaveLength(2048);
        await expect(getUrlMapping(context, urlSegment)).resolves.toBeNull();
        expect(mockCreateApiClients).not.toHaveBeenCalled();
        expect(mockGetUrlMapping).not.toHaveBeenCalled();
    });

    test.each([
        ['site', null, 'en-US'],
        ['locale', 'RefArch', null],
    ])('rejects missing %s context before client creation', async (_label, siteId, localeId) => {
        const { context } = createContext(siteId, localeId);

        await expect(getUrlMapping(context, 'legacy/path')).rejects.toThrow(/context not initialized/i);
        expect(mockCreateApiClients).not.toHaveBeenCalled();
    });

    test('returns null for a Shopper SEO 404', async () => {
        const { context } = createContext();
        mockGetUrlMapping.mockRejectedValue(apiError(404));

        await expect(getUrlMapping(context, 'missing')).resolves.toBeNull();
        expect(mockGetUrlMapping).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['400', apiError(400)],
        ['401', apiError(401)],
        ['403', apiError(403)],
        ['429', apiError(429)],
        ['500', apiError(500)],
        ['network', new TypeError('Network failed')],
        ['timeout', new DOMException('Timed out', 'TimeoutError')],
    ])('rethrows %s errors unchanged without retrying', async (_label, error) => {
        const { context } = createContext();
        mockGetUrlMapping.mockRejectedValue(error);

        await expect(getUrlMapping(context, 'legacy/path')).rejects.toBe(error);
        expect(mockGetUrlMapping).toHaveBeenCalledTimes(1);
    });
});

describe('getPageMetaTags', () => {
    test('initiates cancellation of concurrent bodies before either metadata fallback resolves', async () => {
        const { context } = createContext();
        vi.useFakeTimers();
        const { createTimeoutFetch } =
            await vi.importActual<typeof import('@/lib/api-clients.server')>('@/lib/api-clients.server');
        const { getPageMetaTagsRemainingMs, getPageMetaTagsSignal } = await import('@/lib/seo/page-meta-tags-policy');
        const events: string[] = [];
        const wrapped = createTimeoutFetch(
            context,
            (input, init) => {
                const name = String(input).split('/').pop() ?? 'unknown';
                init?.signal?.addEventListener('abort', () => events.push(`abort-${name}`), { once: true });
                return Promise.resolve(
                    new Response(
                        new ReadableStream({
                            cancel: () => {
                                events.push(`cancel-${name}`);
                            },
                        })
                    )
                );
            },
            null,
            () => getPageMetaTagsRemainingMs(context),
            () => getPageMetaTagsSignal(context)
        );
        mockGetPageMetaTags.mockImplementation(async ({ params }) => {
            await Promise.resolve(); // SDK/auth middleware yields before reaching the transport.
            const response = await wrapped(`https://api.example/page-meta-tags/${params.path.scope}`);
            return { data: await response.json() };
        });
        try {
            const calls = ['home', 'content_detail'].map((scope) =>
                getPageMetaTags(
                    context,
                    scope === 'home' ? { scope } : { scope: 'content_detail', contentId: 'about' }
                ).then((result) => {
                    events.push(`fallback-${scope}`);
                    return result;
                })
            );
            await vi.advanceTimersByTimeAsync(1499);
            expect(vi.getTimerCount()).toBe(1);
            expect(events).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(await Promise.all(calls)).toEqual([{ status: 'unavailable' }, { status: 'unavailable' }]);
            expect(vi.getTimerCount()).toBe(0);
            for (const scope of ['home', 'content_detail']) {
                expect(events.indexOf(`abort-${scope}`)).toBeGreaterThanOrEqual(0);
                expect(events.indexOf(`cancel-${scope}`)).toBeGreaterThanOrEqual(0);
                expect(events.indexOf(`cancel-${scope}`)).toBeLessThan(events.indexOf('fallback-home'));
                expect(events.indexOf(`cancel-${scope}`)).toBeLessThan(events.indexOf('fallback-content_detail'));
            }
        } finally {
            vi.useRealTimers();
        }
    });
    test('lets shared authentication finish for unrelated commerce after metadata expires', async () => {
        vi.useFakeTimers();
        const { context } = createContext();
        const { createTimeoutFetch } =
            await vi.importActual<typeof import('@/lib/api-clients.server')>('@/lib/api-clients.server');
        const { getPageMetaTagsRemainingMs, getPageMetaTagsSignal } = await import('@/lib/seo/page-meta-tags-policy');
        let authenticate!: () => void;
        const authentication = new Promise<void>((resolve) => {
            authenticate = resolve;
        });
        const transport = vi.fn().mockResolvedValue(new Response('{"data":[]}'));
        const wrapped = createTimeoutFetch(
            context,
            transport,
            null,
            () => getPageMetaTagsRemainingMs(context),
            () => getPageMetaTagsSignal(context)
        );
        mockGetPageMetaTags.mockImplementation(async () => {
            await authentication;
            return { data: await (await wrapped('https://api.example/page-meta-tags/home')).json() };
        });
        const commerce = vi.fn().mockResolvedValue('commerce result');
        const unrelated = authentication.then(commerce);
        try {
            const pending = getPageMetaTags(context, { scope: 'home' });
            await vi.advanceTimersByTimeAsync(1500);
            await expect(pending).resolves.toEqual({ status: 'unavailable' });
            expect(commerce).not.toHaveBeenCalled();
            authenticate();
            expect(await unrelated).toBe('commerce result');
            await vi.advanceTimersByTimeAsync(0);
            expect(transport).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
    test('bounds SDK middleware waits, observes late errors and prevents calls after the shared deadline', async () => {
        vi.useFakeTimers();
        try {
            const { context } = createContext();
            let fail!: (error: unknown) => void;
            mockGetPageMetaTags.mockReturnValueOnce(
                new Promise((_resolve, reject) => {
                    fail = reject;
                })
            );
            const pending = getPageMetaTags(context, { scope: 'home' });
            await vi.advanceTimersByTimeAsync(1500);
            await expect(pending).resolves.toEqual({ status: 'unavailable' });
            await expect(getPageMetaTags(context, { scope: 'content_detail', contentId: 'late' })).resolves.toEqual({
                status: 'unavailable',
            });
            expect(mockGetPageMetaTags).toHaveBeenCalledTimes(1);
            fail(new AuthTokenInvalidError());
            await vi.advanceTimersByTimeAsync(1);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
    beforeEach(() => {
        vi.clearAllMocks();
        mockConfig.features.pageMetaTags.enabled = true;
        mockGetPageMetaTags.mockResolvedValue({ data: { scope: 'home', locale: 'en-US', data: [] } });
    });
    test.each([
        { scope: 'home' },
        { scope: 'product_detail', productId: 'variant-1' },
        { scope: 'product_listing', categoryId: 'women' },
        { scope: 'content_detail', contentId: 'preview-page' },
        { scope: 'content_listing', folderId: 'help' },
    ] as const)('passes the underscored scope and exact context for $scope', async (target) => {
        const { context } = createContext();
        const { scope, ...ids } = target;
        await getPageMetaTags(context, target);
        expect(mockGetPageMetaTags).toHaveBeenCalledExactlyOnceWith({
            params: { path: { scope }, query: { siteId: 'RefArch', locale: 'en-US', ...ids } },
        });
    });
    test('empty 200 is successful and a disabled feature makes no client or request', async () => {
        const { context } = createContext();
        await expect(getPageMetaTags(context, { scope: 'home' })).resolves.toEqual({
            status: 'success',
            result: { scope: 'home', locale: 'en-US', data: [] },
        });
        vi.clearAllMocks();
        mockConfig.features.pageMetaTags.enabled = false;
        await expect(getPageMetaTags(context, { scope: 'home' })).resolves.toEqual({ status: 'disabled' });
        expect(createApiClients).not.toHaveBeenCalled();
    });
    test.each([400, 403, 404, 429, 500, 503])('degrades optional HTTP %s without retry', async (status) => {
        mockGetPageMetaTags.mockRejectedValue(apiError(status));
        await expect(getPageMetaTags(createContext().context, { scope: 'home' })).resolves.toEqual({
            status: 'unavailable',
        });
        expect(mockGetPageMetaTags).toHaveBeenCalledTimes(1);
    });
    test.each([
        new TypeError('Network failed'),
        new DOMException('Timed out', 'TimeoutError'),
    ])('degrades transport failures', async (error) => {
        mockGetPageMetaTags.mockRejectedValue(error);
        await expect(getPageMetaTags(createContext().context, { scope: 'home' })).resolves.toEqual({
            status: 'unavailable',
        });
    });
    test('rethrows invalid shopper tokens for auth recovery', async () => {
        const error = new AuthTokenInvalidError();
        mockGetPageMetaTags.mockRejectedValue(error);
        await expect(getPageMetaTags(createContext().context, { scope: 'home' })).rejects.toBe(error);
    });
    test.each([
        [null, 'en-US'],
        ['RefArch', null],
    ])('requires explicit site and locale before client creation', async (site, locale) => {
        await expect(getPageMetaTags(createContext(site, locale).context, { scope: 'home' })).rejects.toThrow(
            /context not initialized/i
        );
        expect(createApiClients).not.toHaveBeenCalled();
    });
    test('rejects an empty context ID before optional fetching', async () => {
        await expect(
            getPageMetaTags(createContext().context, { scope: 'content_detail', contentId: ' ' })
        ).rejects.toThrow(/context ID/);
        expect(createApiClients).not.toHaveBeenCalled();
    });
});
