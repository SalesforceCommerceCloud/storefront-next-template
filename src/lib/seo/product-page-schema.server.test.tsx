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
import { renderToString } from 'react-dom/server';
import { RouterContextProvider, createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router';
import { PageJsonLdHead } from '@/components/seo-meta/page-json-ld-head';
import { resolvePageSeo, type PageMetaTag } from './page-meta-tags';
import { resolveProductPageSchema } from './product-page-schema.server';
import type { ShopperProducts } from '@/scapi';
const context = new RouterContextProvider();
const url = 'https://store.example/p/sku';
const product: ShopperProducts.schemas['Product'] = { id: 'sku', name: 'Generated', currency: 'USD', price: 10 };
const graph = {
    '@context': 'https://schema.org',
    '@graph': [
        { '@type': 'Product', '@id': '#product', name: 'Designer' },
        { '@type': 'BreadcrumbList', '@id': '#crumb', itemListElement: [{ '@id': '#product' }] },
    ],
};
function resolve(value: unknown, document: object | object[] = graph) {
    const tags: PageMetaTag[] =
        value === undefined
            ? []
            : [{ id: 'legacy', type: 'jsonld', value: typeof value === 'string' ? value : JSON.stringify(value) }];
    const seo = resolvePageSeo({
        defaults: [],
        primarySource: tags.length ? 'legacy' : 'defaults',
        pageDesignerTags: [{ id: 'graph', type: 'jsonld', value: JSON.stringify(document) }],
        pageTypeTags: tags,
    });
    return resolveProductPageSchema(context, seo, { ...product, pageMetaTags: tags }, url);
}
describe('PDP entity ownership', () => {
    it.each([false, true])('selects the primary Product regardless of graph order: %s', (reverse) => {
        const related = {
            '@type': 'Product',
            '@id': '#related',
            url: 'https://store.example/p/other',
            sku: 'other',
            name: 'Related',
        };
        const primary = { '@type': 'Product', '@id': '#primary', url, sku: 'sku', name: 'Primary' };
        const nodes = reverse ? [primary, related] : [related, primary];
        const result = resolve({ name: 'Override' }, nodes);
        const data = result.jsonLd[0].data as Array<Record<string, unknown>>;
        expect(data.find((node) => node['@id'] === '#related')).toEqual(related);
        expect(data.find((node) => node['@id'] === '#primary')).toMatchObject({ name: 'Override', sku: 'sku' });
        expect(result.productSchema).toBeUndefined();
    });
    it('leaves equally plausible Products authored instead of selecting by order', () => {
        const nodes = [
            { '@type': 'Product', '@id': '#one', url, sku: 'sku', name: 'One' },
            { '@type': 'Product', '@id': '#two', url, sku: 'sku', name: 'Two' },
        ];
        const result = resolve({ name: 'Override' }, nodes);
        expect(result.jsonLd[0].data).toEqual(nodes);
        expect(result.productSchema).toMatchObject({ name: 'Override' });
    });
    it('preserves an unrelated singleton with a same-document ID', () => {
        const related = {
            '@type': 'Product',
            '@id': '#related',
            url: 'https://store.example/p/other',
            sku: 'other',
            name: 'Related',
        };
        const result = resolve({ name: 'Override' }, related);
        expect(result.jsonLd[0].data).toEqual(related);
        expect(result.productSchema).toMatchObject({ name: 'Override', sku: 'sku' });
    });
    it('merges identical Product URNs without emitting a duplicate generated entity', () => {
        const document = {
            ...graph,
            '@graph': [
                { '@type': 'Product', '@id': 'urn:product:sku', url, sku: 'sku', name: 'Designer' },
                { '@type': 'BreadcrumbList', itemListElement: [{ '@id': 'urn:product:sku' }] },
            ],
        };
        const result = resolve({ '@id': 'urn:product:sku', name: 'Override' }, document);
        expect(result.productSchema).toBeUndefined();
        const data = result.jsonLd[0].data as typeof document;
        expect(data['@graph'][0]).toMatchObject({ '@id': 'urn:product:sku', name: 'Override' });
        expect(data['@graph'][1]).toEqual(document['@graph'][1]);
    });

    it('retains a generated default context when a standalone Product has no authored context', () => {
        const result = resolve({ sku: 'legacy' }, { '@type': 'Product', name: 'Designer' });
        expect(result.jsonLd[0].data).toMatchObject({
            '@context': 'https://schema.org',
            '@type': 'Product',
            sku: 'legacy',
        });
    });
    it('preserves graph bases and references when their Product belongs to another document', () => {
        const foreign = {
            ...graph,
            '@context': { '@vocab': 'https://schema.org/', '@base': 'https://other.example/' },
        };
        const result = resolve({ sku: 'legacy' }, foreign);
        expect(result.jsonLd[0].data).toEqual(foreign);
        expect(result.productSchema).toMatchObject({ sku: 'legacy', url });
    });
    it('does not change an authored entity base through a higher-priority context override', () => {
        const result = resolve({ '@context': { '@base': 'https://other.example/' }, sku: 'legacy' });
        expect(result.jsonLd[0].data).toEqual(graph);
        expect(result.productSchema).toMatchObject({ sku: 'legacy' });
    });
    it.each([[], '{bad', undefined])('preserves the mixed graph when legacy input is not accepted: %s', (value) => {
        const result = resolve(value);
        expect(result.jsonLd[0].data).toEqual(graph);
        expect(result.productSchema).toBeUndefined();
    });
    it('merges generated defaults, PD fields and accepted legacy overrides without losing siblings or references', () => {
        const result = resolve({ sku: 'legacy', name: 'Primary' });
        const data = result.jsonLd[0].data as typeof graph;
        expect(data['@context']).toBe('https://schema.org');
        expect(data['@graph'][0]).toMatchObject({
            '@type': 'Product',
            '@id': '#product',
            name: 'Primary',
            sku: 'legacy',
        });
        expect(data['@graph'][1]).toEqual(graph['@graph'][1]);
        expect(result.productSchema).toBeUndefined();
        expect(graph['@graph'][0].name).toBe('Designer');
    });
    it('supports array documents and retains unrelated explicitly identified Products', () => {
        const unrelated = { '@type': 'Product', '@id': 'https://store.example/p/other', name: 'Other' };
        const result = resolve({ sku: 'legacy' }, [...graph['@graph'], unrelated]);
        expect((result.jsonLd[0].data as object[])[2]).toEqual(unrelated);
        expect((result.jsonLd[0].data as object[])[0]).toMatchObject({ sku: 'legacy', '@id': '#product' });
    });
    it('does not rewrite a distinct authored identity to the higher-priority entity ID', () => {
        const result = resolve({ '@id': 'https://store.example/p/other-primary', sku: 'legacy' });
        expect(result.jsonLd[0].data).toEqual(graph);
        expect(result.productSchema).toMatchObject({ '@id': 'https://store.example/p/other-primary', sku: 'legacy' });
    });
    it.each([
        { value: { sku: 'legacy' }, authored: graph },
        { value: [], authored: graph },
        {
            value: { '@id': 'urn:product:sku', name: 'Override' },
            authored: {
                ...graph,
                '@graph': [
                    { '@type': 'Product', '@id': 'urn:product:sku', url, sku: 'sku' },
                    { '@type': 'BreadcrumbList', itemListElement: [{ '@id': 'urn:product:sku' }] },
                ],
            },
        },
    ])('renders Product and BreadcrumbList in the initial head with zero body scripts: %s', async ({
        value,
        authored,
    }) => {
        const pageSeo = resolve(value, authored);
        function Document() {
            return (
                <html lang="en">
                    <head>
                        <PageJsonLdHead nonce="qa-nonce" />
                    </head>
                    <body>
                        <p>Product</p>
                    </body>
                </html>
            );
        }
        const handler = createStaticHandler([
            { id: 'root', path: '/', element: <Document />, loader: () => ({ pageSeo }) },
        ]);
        const result = await handler.query(new Request('https://store.example/'));
        if (result instanceof Response) throw new Error('Unexpected response');
        const router = createStaticRouter(handler.dataRoutes, result);
        const html = renderToString(<StaticRouterProvider router={router} context={result} hydrate={false} />);
        const document = new DOMParser().parseFromString(html, 'text/html');
        const scripts = document.head.querySelectorAll('script[type="application/ld+json"]');
        expect(scripts).toHaveLength(1);
        expect(scripts[0].getAttribute('nonce')).toBe('qa-nonce');
        const data = JSON.parse(scripts[0].textContent ?? 'null');
        expect(data['@graph'].map((node: Record<string, unknown>) => node['@type'])).toEqual([
            'Product',
            'BreadcrumbList',
        ]);
        expect(document.body.querySelector('script')).toBeNull();
    });
});
