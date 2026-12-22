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
import { describe, it, expect } from 'vitest';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { SwatchSectionSummary } from './swatch-section-summary';

const disLink =
    'https://edge.disstg.commercecloud.salesforce.com/dw/image/v2/ZZRF_001/on/demandware.static/-/Sites-catalog/default/images/small/fabric.jpg';

describe('SwatchSectionSummary', () => {
    it('sizes the thumbnail to its 36px (size-9) box at every breakpoint', () => {
        render(
            <ConfigProvider config={mockConfig}>
                <SwatchSectionSummary
                    label="Fabric"
                    selectedName="Navy"
                    image={{ link: disLink, disBaseLink: disLink, alt: 'Navy fabric' }}
                />
            </ConfigProvider>
        );

        const sources = Array.from(
            screen.getByRole('img', { name: 'Navy fabric' }).closest('picture')?.querySelectorAll('source') ?? []
        );
        expect(sources.length).toBeGreaterThan(0);
        for (const source of sources) {
            expect(source).toHaveAttribute('sizes', '36px');
            expect(source.getAttribute('srcset')).toMatch(/sw=36\b.* 36w, .*sw=72\b.* 72w/);
        }
    });
});
