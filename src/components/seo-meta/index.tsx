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

import { useTranslation } from 'react-i18next';
import { buildDefaultSeoMeta, DEFAULT_SITE_NAME_KEY, type SeoMetaProps } from '@/lib/seo/default-meta';

export { DEFAULT_SITE_NAME_KEY, type SeoMetaProps } from '@/lib/seo/default-meta';

/**
 * Renders SEO `<title>`, `<meta>`, Open Graph, and X (formerly Twitter) Card tags using
 * React 19 document metadata hoisting.
 *
 * Tags rendered anywhere in the component tree are automatically hoisted to `<head>`
 * without merging conflicting values. Routes using resolved PMTs merge descriptors before rendering.
 * This works with streaming/Suspense — when data resolves, the tags are sent and hoisted.
 *
 * **X Card auto-derivation:** When `openGraph` is provided without an explicit `twitter` prop,
 * X Card tags (`twitter:*` meta tags) are generated from the Open Graph values
 * (`summary_large_image` if an image is present, `summary` otherwise). Pass `twitter`
 * explicitly to override. The `twitter:` prefix is still the standard used by X's crawler.
 *
 * Usage: render `<SeoMeta>` inside any route component.
 *
 * @example
 * ```tsx
 * // Standard page — title gets the site name appended automatically
 * // Renders: <title>Classic Leather Jacket | NextGen PWA Kit Store</title>
 * // Product page with OG + auto-derived X Card
 * <SeoMeta
 *     title="Classic Leather Jacket"
 *     description="Premium leather jacket with a tailored fit."
 *     openGraph={{ type: 'product', url: 'https://store.com/product/jacket', image: 'https://...' }}
 * />
 *
 * // Full control over title (e.g., homepage) — no site name suffix
 * // Renders: <title>NextGen PWA Kit Store</title>
 * <SeoMeta rawTitle title="NextGen PWA Kit Store" />
 *
 * // Auth-protected page — no indexing
 * // Renders: <title>Order History | NextGen PWA Kit Store</title>
 * <SeoMeta title="Order History" noIndex />
 * ```
 */
export function SeoMeta(props: SeoMetaProps) {
    const { t } = useTranslation('common');
    const meta = buildDefaultSeoMeta({ ...props, siteName: props.siteName ?? t(DEFAULT_SITE_NAME_KEY) });
    return (
        <>
            {meta.map((descriptor) => {
                if ('title' in descriptor) return <title key="title">{descriptor.title}</title>;
                if ('name' in descriptor)
                    return <meta key={`name:${descriptor.name}`} name={descriptor.name} content={descriptor.content} />;
                if ('property' in descriptor)
                    return (
                        <meta
                            key={`property:${descriptor.property}`}
                            property={descriptor.property}
                            content={descriptor.content}
                        />
                    );
                return null;
            })}
        </>
    );
}
