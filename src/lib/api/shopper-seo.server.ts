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
import type { PageMetaTagsTarget } from '@/lib/seo/page-meta-tags';
import { acquirePageMetaTagsDeadline, getPageMetaTagsRemainingMs } from '@/lib/seo/page-meta-tags-policy';
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import {
    ApiError,
    abortable,
    AuthTokenInvalidError,
    BUILT_IN_CLIENT_DEFAULTS,
    defaultQuerySerializer,
    type ShopperSeo,
} from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getScapiBaseUrl } from '@/lib/utils';
import { performanceTimerContext, PERFORMANCE_MARKS } from '@/middlewares/performance-metrics';

const MAX_ENDPOINT_URL_LENGTH = 2047;
const OPERATION_PATH = '/organizations/{organizationId}/url-mapping';

type UrlMapping = ShopperSeo.schemas['UrlMapping'];

const RESOURCE_TYPES: ReadonlySet<string> = new Set<NonNullable<UrlMapping['resourceType']>>([
    'CATEGORY',
    'PRODUCT',
    'CONTENT_ASSET',
]);
const RESOURCE_SUB_TYPES: ReadonlySet<string> = new Set<NonNullable<UrlMapping['resourceSubType']>>([
    'STANDARD_CONTENT_ASSET',
    'PAGE_DESIGNER_CONTENT_ASSET',
]);

function isResourceType(value: string): value is NonNullable<UrlMapping['resourceType']> {
    return RESOURCE_TYPES.has(value);
}

function isResourceSubType(value: string): value is NonNullable<UrlMapping['resourceSubType']> {
    return RESOURCE_SUB_TYPES.has(value);
}

/**
 * Shopper SEO returns `resourceType` and `resourceSubType` in lowercase (for example `product` or
 * `standard_content_asset`), while the API spec declares uppercase values. Normalize to the spec casing
 * so callers can compare against the declared enum values. Values outside the spec enums are returned
 * unchanged, so the resolver keeps treating them as generic destination redirects.
 */
function normalizeUrlMapping(mapping: UrlMapping): UrlMapping {
    const { resourceType, resourceSubType } = mapping;
    const type = typeof resourceType === 'string' ? resourceType.toUpperCase() : undefined;
    const subType = typeof resourceSubType === 'string' ? resourceSubType.toUpperCase() : undefined;
    return {
        ...mapping,
        ...(type !== undefined && isResourceType(type) && { resourceType: type }),
        ...(subType !== undefined && isResourceSubType(subType) && { resourceSubType: subType }),
    };
}

/**
 * Fetch a Shopper SEO URL mapping for the active site and locale.
 *
 * @env {string} [SCAPI_PROXY_HOST] - Optional. Overrides the Commerce API host used to validate the exact request URL.
 */
export async function getUrlMapping(
    context: RouterContextProvider | Readonly<RouterContextProvider>,
    urlSegment: string
): Promise<UrlMapping | null> {
    const activeSite = context.get(siteContext);
    const siteId = activeSite?.site?.id;
    const locale = activeSite?.locale?.id;
    if (!siteId || !locale) {
        throw new Error('Site and locale context not initialized. Ensure site context middleware is configured.');
    }

    const { shortCode, organizationId } = getConfig(context).commerce.api;
    const query = {
        urlSegment,
        siteId,
        locale,
        personalized: 'none' as const,
    };
    const serializedQuery = defaultQuerySerializer({ siteId, locale, urlSegment, personalized: 'none' });
    const operationPath = OPERATION_PATH.replace('{organizationId}', organizationId);
    const endpointUrl = `${getScapiBaseUrl(shortCode)}${BUILT_IN_CLIENT_DEFAULTS.shopperSeo.basePath}${operationPath}?${serializedQuery}`;
    if (endpointUrl.length > MAX_ENDPOINT_URL_LENGTH) {
        return null;
    }

    const performanceTimer = context.get(performanceTimerContext);
    const performanceMark = PERFORMANCE_MARKS.apiCall.create({
        className: 'ShopperSeo',
        methodName: 'getUrlMapping',
    });
    const clients = createApiClients(context);
    performanceTimer?.mark(performanceMark, 'start');

    try {
        const { data } = await clients.shopperSeo.getUrlMapping({ params: { query } });
        return data ? normalizeUrlMapping(data) : data;
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            return null;
        }
        throw error;
    } finally {
        performanceTimer?.mark(performanceMark, 'end');
    }
}

export type PageMetaTagsResult =
    | { status: 'success'; result: ShopperSeo.schemas['PageMetaTagsResult'] }
    | { status: 'disabled' | 'unavailable' };

/** Optional metadata uses the shared shopper-token client, proxy routing and transport timeout. */
export async function getPageMetaTags(
    context: Readonly<RouterContextProvider>,
    target: PageMetaTagsTarget
): Promise<PageMetaTagsResult> {
    const activeSite = context.get(siteContext);
    const siteId = activeSite?.site?.id;
    const locale = activeSite?.locale?.id;
    if (!siteId || !locale) {
        throw new Error('Site and locale context not initialized. Ensure site context middleware is configured.');
    }
    const { scope, ...ids } = target;
    const requiredKey = {
        home: null,
        product_detail: 'productId',
        product_listing: 'categoryId',
        content_detail: 'contentId',
        content_listing: 'folderId',
    }[scope];
    if (
        requiredKey === undefined ||
        (requiredKey &&
            !(
                typeof (ids as Record<string, unknown>)[requiredKey] === 'string' &&
                String((ids as Record<string, unknown>)[requiredKey]).trim()
            ))
    ) {
        throw new Error('Page meta tags require a valid scope and context ID.');
    }
    const policy = getConfig(context).features?.pageMetaTags;
    if (policy?.enabled === false) return { status: 'disabled' };
    const deadline = acquirePageMetaTagsDeadline(context, policy?.timeoutMs);
    const remaining = getPageMetaTagsRemainingMs(context, policy?.timeoutMs);
    if (remaining === 0) {
        deadline.release();
        return { status: 'unavailable' };
    }
    const timer = context.get(performanceTimerContext);
    const mark = PERFORMANCE_MARKS.apiCall.create({ className: 'ShopperSeo', methodName: 'getPageMetaTags' });
    timer?.mark(mark, 'start');
    try {
        // The same signal bounds SDK middleware waits and cancels only metadata transports.
        // Authentication/refresh remains owned by the shared auth context.
        const { data } = await abortable(
            createApiClients(context).shopperSeo.getPageMetaTags({
                params: { path: { scope }, query: { siteId, locale, ...ids } },
            }),
            deadline.signal
        );
        if (getPageMetaTagsRemainingMs(context) === 0 || !data || !Array.isArray(data.data))
            return { status: 'unavailable' };
        return { status: 'success', result: data };
    } catch (error) {
        if (error instanceof AuthTokenInvalidError) throw error;
        // Metadata failure must not replace the commerce page or trigger maintenance.
        return { status: 'unavailable' };
    } finally {
        deadline.release();
        timer?.mark(mark, 'end');
    }
}
