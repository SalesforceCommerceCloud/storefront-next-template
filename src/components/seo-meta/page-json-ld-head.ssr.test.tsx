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
import { renderToString } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, Outlet, StaticRouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { PageSeoData } from '@/lib/seo/page-meta-tags';
import { PageJsonLdHead } from './page-json-ld-head';

function Document() {
    return (
        <html lang="en">
            <head>
                <PageJsonLdHead nonce="request-nonce" />
            </head>
            <body>
                <Outlet />
            </body>
        </html>
    );
}

const seo: PageSeoData = {
    meta: [],
    jsonLd: [{ id: 'merchant-content', data: { '@type': 'Article', headline: 'Merchant content' } }],
    merchantSchemaTypes: ['Article'],
    primarySource: 'generic',
};

async function renderRequest(fail: boolean, metadata: PageSeoData = seo) {
    const handler = createStaticHandler([
        {
            id: 'root',
            path: '/',
            element: <Document />,
            errorElement: <Document />,
            // Error rendering must also omit documents from an ancestor loader.
            loader: () => ({ pageSeo: { ...seo, jsonLd: [{ id: 'parent', data: { '@type': 'Organization' } }] } }),
            children: [
                {
                    id: 'content',
                    path: 'content/article',
                    loader: () => {
                        if (fail) throw new Error('Primary content failed');
                        return { pageSeo: metadata };
                    },
                    element: <p>Article body</p>,
                },
            ],
        },
    ]);
    const context = await handler.query(new Request('https://store.example/content/article'));
    if (context instanceof Response) throw new Error('Unexpected redirect');
    const router = createStaticRouter(handler.dataRoutes, context);
    return {
        status: context.statusCode,
        html: renderToString(<StaticRouterProvider router={router} context={context} hydrate={false} />),
    };
}

describe('PageJsonLdHead with server router loaders', () => {
    it('renders only the leaf documents in the initial response head', async () => {
        const { html, status } = await renderRequest(false);
        expect(status).toBe(200);
        const document = new DOMParser().parseFromString(html, 'text/html');
        const scripts = document.head.querySelectorAll('script[type="application/ld+json"]');
        expect(scripts).toHaveLength(1);
        expect(scripts[0].getAttribute('nonce')).toBe('request-nonce');
        expect(JSON.parse(scripts[0].textContent ?? '')).toEqual(seo.jsonLd[0].data);
        expect(document.body.querySelector('script')).toBeNull();
    });

    it('safely renders hostile JSON-LD through the actual server router and head', async () => {
        const hostile = {
            '@type': 'Article',
            text: '</script><script id="pmt-injected">alert(1)</script><!--\u2028\u2029&>',
        };
        const { html, status } = await renderRequest(false, { ...seo, jsonLd: [{ id: 'hostile', data: hostile }] });
        expect(status).toBe(200);
        const document = new DOMParser().parseFromString(html, 'text/html');
        const scripts = document.head.querySelectorAll('script[type="application/ld+json"]');
        expect(scripts).toHaveLength(1);
        expect(scripts[0].getAttribute('nonce')).toBe('request-nonce');
        expect(JSON.parse(scripts[0].textContent ?? '')).toEqual(hostile);
        expect(document.getElementById('pmt-injected')).toBeNull();
        expect(document.body.querySelector('script')).toBeNull();
        expect(scripts[0].textContent).not.toMatch(/[<>&\u2028\u2029]/);
    });

    it('omits ancestor and page documents when the primary loader fails', async () => {
        const { html, status } = await renderRequest(true);
        expect(status).toBe(500);
        expect(html).not.toContain('application/ld+json');
    });
});
