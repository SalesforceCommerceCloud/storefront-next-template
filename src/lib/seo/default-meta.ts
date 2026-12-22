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

export type DefaultSeoMetaDescriptor =
    | { title: string }
    | { name: string; content: string }
    | { property: string; content: string };

/** Translation key for the default site name (within the `common` namespace). */
export const DEFAULT_SITE_NAME_KEY = 'defaultSiteName';

export interface SeoMetaProps {
    /**
     * Page title. How it renders depends on `rawTitle`:
     *
     * - **Default** (`rawTitle` omitted): `"My Page | NextGen PWA Kit Store"` — site name is appended.
     * - **`rawTitle` set**: `"My Page"` — rendered exactly as given, no suffix.
     *
     * When omitted entirely, the site name alone is used as the title.
     */
    title?: string;
    /**
     * Render `title` exactly as provided, without appending ` | {siteName}`.
     * Useful for pages where the title already contains the site name or needs
     * full control (e.g., the homepage: `<SeoMeta rawTitle title="Store Name" />`).
     */
    rawTitle?: boolean;
    /** Meta description. */
    description?: string;
    /** When true, renders `<meta name="robots" content="noindex">` to prevent search engine indexing. */
    noIndex?: boolean;
    noFollow?: boolean;
    /** Override the default site name used in the title suffix. Defaults to the localized `common:defaultSiteName` translation. */
    siteName?: string;
    /** X (formerly Twitter) Card metadata. Omit to skip Card tags entirely (unless `openGraph` is set, in which case Card tags are auto-derived). The `twitter:` meta tag prefix is part of the Card spec and is still used by X. */
    twitter?: {
        cardType?: 'summary' | 'summary_large_image';
        image?: string;
    };
    /** Open Graph metadata for social sharing (Facebook, LinkedIn, etc.). When set without an explicit `twitter` prop, X (formerly Twitter) Card tags are auto-derived from the Open Graph values. */
    openGraph?: {
        /** The OG object type. Defaults to `'website'`. */
        type?: 'website' | 'product' | 'article';
        /** Canonical page URL. Should be an absolute URL matching the `<link rel="canonical">`. */
        url?: string;
        /** Primary image URL. Must be an absolute URL for social platforms to fetch. */
        image?: string;
    };
}

/** Build route defaults without rendering React or reading client translation state. */
export function buildDefaultSeoMeta({
    title,
    rawTitle,
    description,
    noIndex,
    noFollow,
    twitter,
    openGraph,
    siteName,
}: SeoMetaProps & { siteName: string }): DefaultSeoMetaDescriptor[] {
    const fullTitle = title ? (rawTitle ? title : `${title} | ${siteName}`) : siteName;
    const socialTitle = title || siteName;
    const meta: DefaultSeoMetaDescriptor[] = [{ title: fullTitle }];
    if (description) meta.push({ name: 'description', content: description });
    if (noIndex) meta.push({ name: 'robots', content: noFollow ? 'noindex,nofollow' : 'noindex' });
    if (openGraph) {
        meta.push({ property: 'og:title', content: socialTitle });
        if (description) meta.push({ property: 'og:description', content: description });
        meta.push({ property: 'og:type', content: openGraph.type ?? 'website' });
        if (openGraph.url) meta.push({ property: 'og:url', content: openGraph.url });
        if (openGraph.image) meta.push({ property: 'og:image', content: openGraph.image });
        meta.push({ property: 'og:site_name', content: siteName });
    }
    if (twitter || openGraph) {
        meta.push({
            name: 'twitter:card',
            content: twitter?.cardType ?? (openGraph?.image ? 'summary_large_image' : 'summary'),
        });
        meta.push({ name: 'twitter:title', content: socialTitle });
        if (description) meta.push({ name: 'twitter:description', content: description });
        const image = twitter?.image ?? openGraph?.image;
        if (image) meta.push({ name: 'twitter:image', content: image });
    }
    return meta;
}
