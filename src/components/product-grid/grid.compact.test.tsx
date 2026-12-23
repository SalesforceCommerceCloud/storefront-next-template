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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ShopperSearch } from '@/scapi';
import { createConfigWrapper } from '@/test-utils/config';
import ProductGrid, { ProductGridSkeleton } from './grid';

vi.mock('@/components/product-tile', () => ({
    ProductTile: ({
        product,
        variant,
        quickAddPlacement,
    }: {
        product: ShopperSearch.schemas['ProductSearchHit'];
        variant?: string;
        quickAddPlacement?: string;
    }) => <div data-testid={`tile-${product.productId}`} data-variant={variant} data-placement={quickAddPlacement} />,
    ProductTileProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const imageProviderSpy = vi.fn();
vi.mock('@/providers/dynamic-image', () => ({
    default: ({ children, value }: { children: React.ReactNode; value?: { widths?: string[] } }) => {
        imageProviderSpy(value);
        return <>{children}</>;
    },
}));

vi.mock('@/components/category-skeleton', () => ({
    ProductTileSkeleton: ({ variant }: { variant?: string }) => (
        <div data-testid="tile-skeleton" data-variant={variant} />
    ),
}));

const ConfigWrapper = createConfigWrapper({
    app: {
        pages: {
            category: { grid: { tileVariant: 'compact', columns: { base: 2, sm: 3, md: 5, lg: 6, xl: 7, '2xl': 8 } } },
        },
    },
} as never);

const hit = (id: string): ShopperSearch.schemas['ProductSearchHit'] => ({ productId: id, productName: id });

const renderGrid = (props: Partial<React.ComponentProps<typeof ProductGrid>>) =>
    render(
        <MemoryRouter>
            <ConfigWrapper>
                <ProductGrid {...props} />
            </ConfigWrapper>
        </MemoryRouter>
    );

describe('ProductGrid with a compact grid config', () => {
    beforeEach(() => vi.clearAllMocks());

    test('applies configured column classes', () => {
        const { container } = renderGrid({ critical: [hit('a')] });
        expect(container.querySelector('.grid')).toHaveClass(
            'grid-cols-2',
            'sm:grid-cols-3',
            'md:grid-cols-5',
            'lg:grid-cols-6',
            'xl:grid-cols-7',
            '2xl:grid-cols-8'
        );
    });

    test('passes the compact variant and corner quick-add to critical, non-critical and appended tiles', () => {
        renderGrid({ critical: [hit('c')], nonCritical: [hit('n')], appended: [hit('x')] });
        for (const id of ['c', 'n', 'x']) {
            expect(screen.getByTestId(`tile-${id}`)).toHaveAttribute('data-variant', 'compact');
            expect(screen.getByTestId(`tile-${id}`)).toHaveAttribute('data-placement', 'corner');
        }
    });

    test('uses compact skeletons for trailing placeholders', () => {
        renderGrid({ critical: [hit('c')], skeletonCount: 2 });
        expect(screen.getAllByTestId('tile-skeleton')[0]).toHaveAttribute('data-variant', 'compact');
    });

    test('derives image widths from the configured columns', () => {
        renderGrid({ critical: [hit('c')], hasRefinementsPanel: false });
        const widths = imageProviderSpy.mock.calls[0][0].widths as string[];
        expect(widths).toHaveLength(6);
        expect(widths).not.toEqual(['40vw', '25vw', '18vw', '18vw', '20vw', '20vw']);
    });

    test('loading skeleton uses compact tile skeletons', () => {
        render(
            <ConfigWrapper>
                <ProductGridSkeleton count={3} />
            </ConfigWrapper>
        );
        const skeletons = screen.getAllByTestId('tile-skeleton');
        expect(skeletons).toHaveLength(3);
        expect(skeletons[0]).toHaveAttribute('data-variant', 'compact');
    });
});
