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
import { render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageSeoData } from '@/lib/seo/page-meta-tags';
import { PageJsonLdHead } from './page-json-ld-head';

const state = vi.hoisted(() => ({
    matches: [] as Array<{ loaderData: { pageSeo?: PageSeoData } | undefined }>,
    error: undefined as unknown,
}));
vi.mock('react-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router')>()),
    useMatches: () => state.matches,
    useRouteError: () => state.error,
}));

const pageSeo = (id: string, name: string): PageSeoData => ({
    meta: [],
    jsonLd: [{ id, data: { '@type': 'Product', name } }],
    merchantSchemaTypes: ['Product'],
    primarySource: 'generic',
});

beforeEach(() => {
    state.matches = [];
    state.error = undefined;
});

describe('PageJsonLdHead', () => {
    it('emits merchant documents in raw SSR head with the CSP nonce', () => {
        state.matches = [{ loaderData: {} }, { loaderData: { pageSeo: pageSeo('merchant-product', 'Jacket') } }];
        const html = renderToStaticMarkup(
            <html lang="en">
                <head>
                    <PageJsonLdHead nonce="request-nonce" />
                </head>
                <body />
            </html>
        );
        expect(html).toContain(
            '<head><script id="page-meta-merchant-product" type="application/ld+json" nonce="request-nonce">'
        );
        expect(html).toContain('"name":"Jacket"');
        expect(html.split('<body')[1]).not.toContain('application/ld+json');
    });

    it('keeps merged PDP schema separate from merchant document IDs', () => {
        const seo = pageSeo('product-schema', 'Merchant');
        seo.productSchema = { '@type': 'Product', name: 'Merged PDP' };
        state.matches = [{ loaderData: { pageSeo: seo } }];
        const { container } = render(<PageJsonLdHead nonce="test-nonce" />);
        expect(container.querySelectorAll('script')).toHaveLength(2);
        expect(container.querySelector('#product-schema')?.textContent).toContain('Merged PDP');
        expect(container.querySelector('#page-meta-product-schema')?.textContent).toContain('Merchant');
    });

    it('keeps a nonserializable optional document from breaking the head', () => {
        const seo = pageSeo('circular', 'unused');
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        seo.jsonLd[0].data = circular;
        state.matches = [{ loaderData: { pageSeo: seo } }];
        const html = renderToStaticMarkup(<PageJsonLdHead nonce="request-nonce" />);
        expect(html).toBe('');
    });

    it('uses the deepest current page and removes stale scripts on navigation', () => {
        state.matches = [
            { loaderData: { pageSeo: pageSeo('parent', 'Parent') } },
            { loaderData: { pageSeo: pageSeo('product', 'First') } },
        ];
        const { container, rerender } = render(<PageJsonLdHead />);
        expect(container.querySelectorAll('script')).toHaveLength(1);
        expect(container.textContent).toContain('First');
        state.matches = [{ loaderData: { pageSeo: pageSeo('product', 'Second') } }];
        rerender(<PageJsonLdHead />);
        expect(container.textContent).toContain('Second');
        expect(container.textContent).not.toContain('First');
        state.matches = [{ loaderData: {} }, { loaderData: undefined }];
        rerender(<PageJsonLdHead />);
        expect(container.querySelector('script')).toBeNull();
    });

    it('omits page scripts on an error even if previous data is present', () => {
        state.matches = [{ loaderData: { pageSeo: pageSeo('product', 'Stale') } }];
        state.error = new Error('Page failed');
        const { container } = render(<PageJsonLdHead />);
        expect(container.querySelector('script')).toBeNull();
    });

    it('preserves array documents and prevents script-delimiter injection', () => {
        const seo = pageSeo('documents', 'unused');
        seo.jsonLd[0].data = [{ '@type': 'Product', name: '</script><img src=x>' }];
        state.matches = [{ loaderData: { pageSeo: seo } }];
        const html = renderToStaticMarkup(<PageJsonLdHead />);
        expect(html).not.toContain('<img');
        const document = new DOMParser().parseFromString(html, 'text/html');
        expect(JSON.parse(document.querySelector('script')?.textContent ?? '')).toEqual(seo.jsonLd[0].data);
    });
});
