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
import { describe, expect, it, vi } from 'vitest';
import {
    collectMerchantSchemaTypes,
    mergePageMetaDescriptors,
    parseJsonLdDocument,
    resolvePageSeo,
    serializeJsonLdDocument,
    type PageMetaTag,
} from './page-meta-tags';

const tag = (type: string, id: string, value: string): PageMetaTag => ({ type, id, value });
const canonicalUrl = 'https://store.example/global/en-GB/p/jacket';

describe('resolved page metadata', () => {
    it('uses page-type values over PD values and retains extra PD tags', () => {
        const seo = resolvePageSeo({
            defaults: [{ title: 'Default | Store' }, { name: 'description', content: 'Default description' }],
            pageDesignerTags: [tag('title', 'title', 'PD title'), tag('name', 'robots', 'noindex')],
            pageTypeTags: [tag('title', 'title', 'Merchant title'), tag('name', 'description', 'Merchant description')],
            primarySource: 'generic',
        });
        expect(seo.meta).toEqual([
            { name: 'robots', content: 'noindex' },
            { title: 'Merchant title' },
            { name: 'description', content: 'Merchant description' },
        ]);
    });

    it('keeps the last valid scalar tag and ignores unsupported/untyped tags', () => {
        const seo = resolvePageSeo({
            defaults: [],
            pageTypeTags: [
                tag('title', 'title', 'First'),
                tag('title', 'title', 'Last'),
                tag('name', 'description', 'First description'),
                tag('name', 'description', 'Last description'),
                tag('link', 'canonical', 'https://unconfirmed.example'),
                { id: 'description', value: 'Untyped' },
                tag('name', '', 'Invalid ID'),
            ],
            primarySource: 'generic',
        });
        expect(seo.meta).toEqual([{ title: 'Last' }, { name: 'description', content: 'Last description' }]);
    });

    it('preserves ordered repeated property tags from the winning source', () => {
        expect(
            mergePageMetaDescriptors(
                [{ property: 'og:image', content: 'default.jpg' }],
                [
                    { property: 'og:image', content: 'first.jpg' },
                    { property: 'og:image:width', content: '100' },
                    { property: 'og:image', content: 'second.jpg' },
                    { property: 'og:image:width', content: '200' },
                ]
            )
        ).toEqual([
            { property: 'og:image', content: 'first.jpg' },
            { property: 'og:image:width', content: '100' },
            { property: 'og:image', content: 'second.jpg' },
            { property: 'og:image:width', content: '200' },
        ]);
    });

    it('retains root canonical and separate locale alternates', () => {
        const links = [
            { tagName: 'link', rel: 'canonical', href: canonicalUrl },
            { tagName: 'link', rel: 'alternate', hrefLang: 'en-GB', href: canonicalUrl },
            { tagName: 'link', rel: 'alternate', hrefLang: 'en-US', href: 'https://store.example/us/en-US/p/jacket' },
        ];
        expect(mergePageMetaDescriptors(links, [{ title: 'Merchant' }])).toEqual([...links, { title: 'Merchant' }]);
    });

    it('treats empty generic results as defaults without adding legacy documents', () => {
        const seo = resolvePageSeo({
            defaults: [{ title: 'Default' }],
            pageTypeTags: [],
            primarySource: 'generic',
        });
        expect(seo.meta).toEqual([{ title: 'Default' }]);
        expect(seo.primarySource).toBe('generic');
        expect(seo.jsonLd).toEqual([]);
    });

    it('leaves legacy JSON-LD to product schema generation', () => {
        const seo = resolvePageSeo({
            defaults: [],
            pageTypeTags: [
                tag('jsonld', 'legacy-product', '{"@type":"Product"}'),
                tag('title', 'title', 'Legacy title'),
            ],
            pageDesignerTags: [tag('jsonld', 'organization', '{"@type":"Organization"}')],
            primarySource: 'legacy',
        });
        expect(seo.meta).toEqual([{ title: 'Legacy title' }]);
        expect(seo.jsonLd.map((document) => document.id)).toEqual(['organization']);
    });

    it('replaces conflicting document IDs without deep-merging documents', () => {
        const seo = resolvePageSeo({
            defaults: [],
            pageDesignerTags: [tag('jsonld', 'product', '{"@type":"Product","name":"PD","extra":true}')],
            pageTypeTags: [tag('jsonld', 'product', '{"@type":"Product","name":"Merchant"}')],
            primarySource: 'generic',
        });
        expect(seo.jsonLd).toEqual([{ id: 'product', data: { '@type': 'Product', name: 'Merchant' } }]);
        expect(seo.merchantSchemaTypes).toEqual(['Product']);
    });
});

describe('blank metadata values', () => {
    it('keeps defaults when higher-priority text tags contain only whitespace and preserves nonblank values verbatim', () => {
        const ignored = vi.fn();
        const seo = resolvePageSeo({
            defaults: [
                { title: 'Default' },
                { name: 'description', content: 'Description' },
                { property: 'og:title', content: 'Default OG' },
            ],
            pageTypeTags: [
                tag('title', 'title', ''),
                tag('name', 'description', ' \t '),
                tag('property', 'og:title', '\n'),
                tag('property', 'og:image', '  image.jpg  '),
            ],
            primarySource: 'generic',
            onIgnoredTags: ignored,
        });
        expect(seo.meta).toEqual([
            { title: 'Default' },
            { name: 'description', content: 'Description' },
            { property: 'og:title', content: 'Default OG' },
            { property: 'og:image', content: '  image.jpg  ' },
        ]);
        expect(ignored).toHaveBeenCalledWith(3);
    });
});

describe('merchant JSON-LD', () => {
    it('accepts object, object-array, and graph documents', () => {
        expect(parseJsonLdDocument('{"@type":"Product"}')).toEqual({ '@type': 'Product' });
        expect(parseJsonLdDocument('[{"@type":"Product"}]')).toEqual([{ '@type': 'Product' }]);
        expect(parseJsonLdDocument('{"@graph":[{"@type":"Product"}]}')).toEqual({ '@graph': [{ '@type': 'Product' }] });
    });

    it.each(['invalid', 'null', '42', '"text"', '[42]', '[null]'])('ignores invalid document %s', (value) => {
        expect(parseJsonLdDocument(value)).toBeNull();
    });

    it('collects top-level and graph types without suppressing schemas for nested references', () => {
        expect(
            collectMerchantSchemaTypes([
                { '@type': 'ItemList', itemListElement: [{ '@type': 'Product' }] },
                { '@graph': [{ '@type': ['https://schema.org/Product', 'Thing'] }, { '@type': 'CollectionPage' }] },
            ])
        ).toEqual(['ItemList', 'Product', 'Thing', 'CollectionPage']);
        expect(collectMerchantSchemaTypes([{ '@type': 'BreadcrumbList', item: { '@type': 'Product' } }])).toEqual([
            'BreadcrumbList',
        ]);
    });

    it('escapes script delimiters and Unicode separators while preserving JSON values', () => {
        const document = { text: '</script><img src=x>&\u2028\u2029' };
        const serialized = serializeJsonLdDocument(document);
        expect(serialized).not.toContain('<');
        expect(serialized).not.toContain('>');
        expect(serialized).not.toContain('&');
        expect(serialized).not.toContain('\u2028');
        expect(serialized).not.toContain('\u2029');
        expect(JSON.parse(serialized)).toEqual(document);
    });
});
