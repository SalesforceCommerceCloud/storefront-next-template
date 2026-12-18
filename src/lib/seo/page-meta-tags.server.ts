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
import { getLogger } from '@/lib/logger.server';
import { isRouteErrorResponse, type RouterContextProvider } from 'react-router';
import { abortable, AuthTokenInvalidError } from '@/scapi';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { getPageMetaTags } from '@/lib/api/shopper-seo.server';
import { buildDefaultSeoMeta, type SeoMetaProps } from '@/lib/seo/default-meta';
import { resolvePageSeo, type PageMetaTag, type PageMetaTagsTarget } from '@/lib/seo/page-meta-tags';
import { acquirePageMetaTagsDeadline, getPageMetaTagsRemainingMs } from '@/lib/seo/page-meta-tags-policy';

type DesignerPage = { id: string } | null;

/** Optional SEO identity for streamed pages; regions keep the original page/error promise. */
export function getDeferredPageIdentity(page: Promise<DesignerPage>): Promise<DesignerPage> {
    return page.catch((error: unknown) => {
        if (error instanceof AuthTokenInvalidError || error instanceof Response || isRouteErrorResponse(error))
            throw error;
        return null;
    });
}

/** Bound only the optional metadata dependency; the route retains its original page promise. */
function waitForMetadataPage(context: object, page: DesignerPage | Promise<DesignerPage>) {
    const deadline = acquirePageMetaTagsDeadline(context);
    return abortable(Promise.resolve(page), deadline.signal)
        .catch((error: unknown) => {
            if (deadline.signal.aborted) return null;
            throw error;
        })
        .finally(() => deadline.release());
}

/**
 * Resolve head metadata without awaiting nested Page Designer component data.
 * Page Designer content identity is explicitly configured until the upstream
 * mapping is confirmed. Missing mappings leave page-type/default metadata active.
 */
export async function loadPageSeo(
    context: Readonly<RouterContextProvider>,
    {
        defaults,
        target,
        page,
        legacyTags = [],
    }: {
        defaults: SeoMetaProps;
        target?: PageMetaTagsTarget;
        page?: Promise<{ id: string } | null> | { id: string } | null;
        legacyTags?: ReadonlyArray<PageMetaTag>;
    }
) {
    const { t } = getTranslation(context);
    const defaultMeta = buildDefaultSeoMeta({
        ...defaults,
        siteName: defaults.siteName ?? t('common:defaultSiteName'),
    });
    const onIgnoredTags = import.meta.env.DEV
        ? (count: number) => getLogger(context).warn('Ignored malformed or unsupported page meta tags', { count })
        : undefined;
    // Observe late failures without changing the promise consumed by the route/regions.
    void Promise.resolve(page).catch(() => undefined);
    const policy = getConfig(context).features?.pageMetaTags;
    if (policy?.enabled === false) {
        return resolvePageSeo({
            defaults: defaultMeta,
            onIgnoredTags,
            pageTypeTags: legacyTags,
            primarySource: legacyTags.length ? 'legacy' : 'defaults',
        });
    }
    const deadline = acquirePageMetaTagsDeadline(context, policy?.timeoutMs);
    try {
        const primaryPromise = target ? getPageMetaTags(context, target) : Promise.resolve(null);
        const mappings = policy?.pageDesignerContentIds ?? {};
        const pdPromise = Object.keys(mappings).length
            ? waitForMetadataPage(context, page ?? null).then((resolved) => {
                  const contentId =
                      resolved?.id && Object.hasOwn(mappings, resolved.id) ? mappings[resolved.id] : undefined;
                  return getPageMetaTagsRemainingMs(context) > 0 &&
                      typeof contentId === 'string' &&
                      contentId.trim() &&
                      !(target?.scope === 'content_detail' && target.contentId === contentId)
                      ? getPageMetaTags(context, { scope: 'content_detail', contentId })
                      : null;
              })
            : Promise.resolve(null);
        const [primary, pd] = await Promise.all([primaryPromise, pdPromise]);
        return resolvePageSeo({
            defaults: defaultMeta,
            pageDesignerTags: pd?.status === 'success' ? pd.result.data : [],
            onIgnoredTags,
            pageTypeTags: primary?.status === 'success' ? primary.result.data : legacyTags,
            primarySource: primary?.status === 'success' ? 'generic' : legacyTags.length ? 'legacy' : 'defaults',
        });
    } finally {
        deadline.release();
    }
}
