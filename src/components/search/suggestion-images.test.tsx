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
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { BrowserRouter } from 'react-router';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig, mockLocale, mockSiteObject } from '@/test-utils/config';
import SuggestionsList from './suggestions-list';
import SuggestionsGrid from './suggestions-grid';

// Renders the real <DynamicImage> (no mock) so the responsive `<source>` output is asserted end to end.
vi.mock('@/hooks/use-analytics', () => ({
    useAnalytics: () => ({ trackClickSearchSuggestion: vi.fn() }),
}));

const disImage =
    'https://edge.disstg.commercecloud.salesforce.com/dw/image/v2/ZZRF_001/on/demandware.static/-/Sites-catalog/default/images/medium/shirt.jpg';

const renderWithProviders = (ui: React.ReactElement) =>
    render(
        <ConfigProvider config={mockConfig}>
            <SiteProvider
                site={mockSiteObject}
                locale={mockLocale}
                language={mockSiteObject.defaultLocale}
                currency={mockSiteObject.defaultCurrency}>
                <BrowserRouter>{ui}</BrowserRouter>
            </SiteProvider>
        </ConfigProvider>
    );

const sourcesFor = (alt: string) =>
    Array.from(screen.getByRole('img', { name: alt }).closest('picture')?.querySelectorAll('source') ?? []);

describe('search suggestion images', () => {
    it('requests the 40px list thumbnail at 1x and 2x instead of the full-size image', () => {
        renderWithProviders(
            <SuggestionsList suggestions={[{ name: 'Shirt', link: '/p/shirt', type: 'product', image: disImage }]} />
        );

        const sources = sourcesFor('Shirt');
        expect(sources.length).toBeGreaterThan(0);
        for (const source of sources) {
            expect(source).toHaveAttribute('sizes', '40px');
            expect(source.getAttribute('srcset')).toMatch(/sw=40\b.* 40w, .*sw=80\b.* 80w/);
        }
    });

    it('sizes product grid tiles by their flyout column width per breakpoint', () => {
        renderWithProviders(<SuggestionsGrid suggestions={[{ name: 'Shirt', link: '/p/shirt', image: disImage }]} />);

        const sources = sourcesFor('Shirt');
        expect(new Set(sources.map((s) => s.getAttribute('sizes')))).toEqual(new Set(['90px', '121px', '152px']));
        const widest = sources.find((s) => s.getAttribute('sizes') === '152px');
        expect(widest?.getAttribute('srcset')).toMatch(/sw=152\b.* 152w, .*sw=304\b.* 304w/);
    });
});
