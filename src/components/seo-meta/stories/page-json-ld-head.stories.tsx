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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import type { PageSeoData } from '@/lib/seo/page-meta-tags';
import { PageJsonLdHead } from '../page-json-ld-head';

const pageSeo: PageSeoData = {
    meta: [],
    jsonLd: [
        {
            id: 'merchant-organization',
            data: { '@context': 'https://schema.org', '@type': 'Organization', name: 'Example Store' },
        },
    ],
    merchantSchemaTypes: ['Organization'],
    primarySource: 'generic',
};

const meta: Meta<typeof PageJsonLdHead> = {
    title: 'Core/SEO/Page JSON LD Head',
    component: PageJsonLdHead,
    tags: ['autodocs', 'interaction'],
    parameters: {
        loaderData: { pageSeo },
        docs: {
            description: {
                component:
                    'Renders the current route’s structured data with a CSP nonce. Inspect the script elements to see the serialized documents; they render in the initial document head in the storefront.',
            },
        },
    },
    render: (args) => (
        <>
            <p>Structured data is serialized into application/ld+json scripts.</p>
            <PageJsonLdHead {...args} />
        </>
    ),
};
export default meta;
type Story = StoryObj<typeof meta>;

export const MerchantOrganization: Story = {
    args: { nonce: 'example-request-nonce' },
    play: async ({ canvasElement, args }) => {
        const script = canvasElement.querySelector<HTMLScriptElement>('#page-meta-merchant-organization');
        await expect(script).toBeInTheDocument();
        await expect(JSON.parse(script?.textContent ?? 'null')).toEqual(pageSeo.jsonLd[0].data);
        await expect(script?.nonce).toBe(args.nonce);
    },
};
