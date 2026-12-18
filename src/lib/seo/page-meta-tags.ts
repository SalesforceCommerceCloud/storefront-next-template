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
import { isRouteErrorResponse, type MetaDescriptor } from 'react-router';
import type { ShopperSeo } from '@/scapi';

/** Existing transport-independent PMT shape, shared with product metadata. */
export type PageMetaTag = ShopperSeo.schemas['PageMetaTag'];

export type PageMetaTagsTarget =
    | { scope: 'home' }
    | { scope: 'product_detail'; productId: string }
    | { scope: 'product_listing'; categoryId: string }
    | { scope: 'content_detail'; contentId: string }
    | { scope: 'content_listing'; folderId: string };

export type JsonLdDocument = Record<string, unknown> | Array<Record<string, unknown>>;

export type PageSeoData = {
    meta: MetaDescriptor[];
    jsonLd: Array<{ id: string; data: JsonLdDocument }>;
    merchantSchemaTypes: string[];
    primarySource: 'generic' | 'legacy' | 'defaults';
    /** Legacy PDP merge output, kept distinct from merchant document IDs. */
    productSchema?: Record<string, unknown>;
};

/** Preserve ancestor canonical/hreflang descriptors when a leaf exports metadata. */
export function buildPageSeoMeta(
    matches: ReadonlyArray<{ id: string; loaderData: unknown } | undefined>,
    pageSeo?: PageSeoData,
    error?: unknown
): MetaDescriptor[] {
    const root = matches.find((match) => match?.id === 'root')?.loaderData as
        | { seoMeta?: MetaDescriptor[] }
        | undefined;
    if (error)
        return isRouteErrorResponse(error) && [403, 404, 410].includes(error.status)
            ? [{ name: 'robots', content: 'noindex,nofollow' }]
            : (root?.seoMeta ?? []);
    // Root descriptors are canonical/hreflang links; the server has already resolved page metadata.
    return [...(root?.seoMeta ?? []), ...(pageSeo?.meta ?? [])];
}

const SCALAR_OG_PROPERTIES = new Set(['og:title', 'og:type', 'og:url', 'og:description', 'og:site_name']);

function descriptorKey(descriptor: MetaDescriptor): string {
    if ('title' in descriptor) return 'title';
    if ('name' in descriptor) return `name:${String(descriptor.name).toLowerCase()}`;
    if ('property' in descriptor) return `property:${String(descriptor.property)}`;
    if ('tagName' in descriptor && descriptor.tagName === 'link') {
        if (descriptor.rel === 'canonical') return 'canonical';
        if (descriptor.rel === 'alternate') return `alternate:${String(descriptor.hrefLang ?? '')}`;
    }
    return JSON.stringify(descriptor);
}

/** Merge complete sources by priority while preserving repeated property tag order. */
export function mergePageMetaDescriptors(...sources: ReadonlyArray<ReadonlyArray<MetaDescriptor>>): MetaDescriptor[] {
    const winners = new Map<string, number>();
    sources.forEach((source, sourceIndex) => {
        source.forEach((descriptor) => winners.set(descriptorKey(descriptor), sourceIndex));
    });
    return sources.flatMap((source, sourceIndex) => {
        const lastPositions = new Map<string, number>();
        source.forEach((descriptor, index) => lastPositions.set(descriptorKey(descriptor), index));
        return source.filter((descriptor, index) => {
            const key = descriptorKey(descriptor);
            if (winners.get(key) !== sourceIndex) return false;
            const repeatedProperty =
                'property' in descriptor &&
                typeof descriptor.property === 'string' &&
                !SCALAR_OG_PROPERTIES.has(descriptor.property);
            return repeatedProperty || lastPositions.get(key) === index;
        });
    });
}

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isJsonLdDocument(value: unknown): value is JsonLdDocument {
    return isObject(value) || (Array.isArray(value) && value.every(isObject));
}

/** Parse object/array documents without modifying merchant-authored JSON values. */
export function parseJsonLdDocument(value: string): JsonLdDocument | null {
    try {
        const parsed: unknown = JSON.parse(value);
        return isJsonLdDocument(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/** Escape raw script delimiters while preserving the parsed document's JSON value. */
export function serializeJsonLdDocument(data: JsonLdDocument): string {
    return JSON.stringify(data)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/** Collect document types, excluding nested offer and item references. */
export function collectMerchantSchemaTypes(documents: ReadonlyArray<JsonLdDocument>): string[] {
    const types = new Set<string>();
    const visit = (node: unknown): void => {
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (!isObject(node)) return;
        const nodeTypes = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
        nodeTypes.forEach((type: unknown) => {
            if (typeof type === 'string') types.add(type.replace(/^https?:\/\/schema\.org\//, ''));
        });
        if ('@graph' in node) visit(node['@graph']);
    };
    documents.forEach(visit);
    return [...types];
}

type NormalizedTags = { meta: MetaDescriptor[]; jsonLd: PageSeoData['jsonLd']; ignored: number };

function normalizeTags(tags: ReadonlyArray<PageMetaTag>): NormalizedTags {
    const meta: MetaDescriptor[] = [];
    let ignored = 0;
    const jsonLd = new Map<string, PageSeoData['jsonLd'][number]>();
    for (const tag of tags) {
        if (
            !tag ||
            typeof tag !== 'object' ||
            typeof tag.id !== 'string' ||
            !tag.id.trim() ||
            typeof tag.value !== 'string' ||
            !tag.value.trim()
        ) {
            ignored++;
            continue;
        }
        switch (tag.type) {
            case 'name':
                meta.push({ name: tag.id, content: tag.value });
                break;
            case 'property':
                meta.push({ property: tag.id, content: tag.value });
                break;
            case 'title':
                meta.push({ title: tag.value });
                break;
            case 'jsonld': {
                const data = parseJsonLdDocument(tag.value);
                if (data) jsonLd.set(tag.id, { id: tag.id, data });
                else ignored++;
                break;
            }
            default:
                ignored++;
        }
    }
    return { meta, jsonLd: [...jsonLd.values()], ignored };
}

/**
 * Resolve defaults < Page Designer < primary page tags. Canonical links stay
 * with the root route; the API does not define a canonical-link wire type.
 */
export function resolvePageSeo({
    defaults,
    pageDesignerTags = [],
    pageTypeTags = [],
    primarySource,
    onIgnoredTags,
}: {
    defaults: ReadonlyArray<MetaDescriptor>;
    pageDesignerTags?: ReadonlyArray<PageMetaTag>;
    pageTypeTags?: ReadonlyArray<PageMetaTag>;
    primarySource: PageSeoData['primarySource'];
    onIgnoredTags?: (count: number) => void;
}): PageSeoData {
    const pd = normalizeTags(pageDesignerTags);
    // Legacy product JSON-LD remains owned by generateProductSchema's merge.
    const primary = normalizeTags(
        primarySource === 'legacy' ? pageTypeTags.filter((tag) => tag && tag.type !== 'jsonld') : pageTypeTags
    );
    if (pd.ignored + primary.ignored > 0) onIgnoredTags?.(pd.ignored + primary.ignored);
    const documents = new Map<string, PageSeoData['jsonLd'][number]>();
    [...pd.jsonLd, ...primary.jsonLd].forEach((document) => documents.set(document.id, document));
    const jsonLd = [...documents.values()];
    return {
        meta: mergePageMetaDescriptors(defaults, pd.meta, primary.meta),
        jsonLd,
        merchantSchemaTypes: collectMerchantSchemaTypes(jsonLd.map((document) => document.data)),
        primarySource,
    };
}

/** Remove generated documents or owned top-level sections supplied by merchant documents. */
export function suppressGeneratedSchema<T extends Record<string, unknown>>(
    schema: T | null,
    types: readonly string[]
): T | null {
    if (!schema) return null;
    const supplied = new Set(types);
    const type = schema['@type'];
    if ((Array.isArray(type) ? type : [type]).some((value) => typeof value === 'string' && supplied.has(value)))
        return null;
    const result = { ...schema };
    for (const key of ['mainEntity', 'breadcrumb']) {
        const node = result[key];
        if (isObject(node) && typeof node['@type'] === 'string' && supplied.has(node['@type'])) delete result[key];
    }
    return result;
}
