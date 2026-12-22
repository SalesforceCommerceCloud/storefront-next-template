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
 *
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { ShopperSearch } from '@/scapi';
import { PromotedBrandShelf, PromotedBrandWithData, type BrandCreative } from './shelf';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, string>) => (opts?.brand ? opts.brand : key),
    }),
}));

vi.mock('@/components/ui/carousel', () => ({
    Carousel: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
        <div data-testid="carousel" {...props}>
            {children}
        </div>
    ),
    CarouselContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    CarouselItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    CarouselNext: () => <button>Next</button>,
    CarouselPrevious: () => <button>Previous</button>,
}));

vi.mock('@/components/product-tile', () => ({
    ProductTile: ({ product }: { product: { productId: string } }) => (
        <div data-testid="product-tile">{product.productId}</div>
    ),
}));

vi.mock('@/components/dynamic-image', () => ({
    default: ({ alt }: { alt: string }) => <img alt={alt} />,
}));

vi.mock('@/components/link', () => ({
    Link: ({
        children,
        to,
        ...props
    }: { children: React.ReactNode; to: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
        <a href={to} {...props}>
            {children}
        </a>
    ),
}));

vi.mock('@/route-paths', () => ({
    routes: { search: '/search' },
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const mockCreative: BrandCreative = {
    src: 'https://example.com/banner.jpg',
    alt: 'Harbor Fizz brand creative',
    href: '/c/harbor-fizz',
    brand: 'Harbor Fizz',
    tagline: 'Sparkling refreshment.',
};

const mockHit = {
    productId: 'prod-001',
    productName: 'Sparkling Water',
    price: 2.99,
} as unknown as ShopperSearch.schemas['ProductSearchHit'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderWithRouter(url: string, element: React.ReactElement) {
    const router = createMemoryRouter([{ path: '/', element }], { initialEntries: [url] });
    return render(<RouterProvider router={router} />);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PromotedBrandShelf', () => {
    test('returns null when hits is empty', () => {
        const { container } = render(<PromotedBrandShelf creative={mockCreative} hits={[]} />);
        expect(container.firstChild).toBeNull();
    });

    test('renders section with data-slot="promoted-brand" when hits is non-empty', () => {
        render(<PromotedBrandShelf creative={mockCreative} hits={[mockHit]} />);
        expect(document.querySelector('[data-slot="promoted-brand"]')).toBeInTheDocument();
    });

    test('renders a product tile for each hit', () => {
        const hits = [mockHit, { ...mockHit, productId: 'prod-002' }];
        render(<PromotedBrandShelf creative={mockCreative} hits={hits} />);
        expect(screen.getAllByTestId('product-tile')).toHaveLength(2);
    });
});

describe('PromotedBrandWithData', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    const baseProps = {
        brandName: 'Harbor Fizz',
        creativeImageUrl: 'https://example.com/banner.jpg',
        creativeAlt: 'Harbor Fizz brand creative',
        brandCategoryId: 'harbor-fizz',
        data: { hits: [mockHit] } as Parameters<typeof PromotedBrandWithData>[0]['data'],
    };

    test('returns null when brandName is missing', () => {
        const { container } = renderWithRouter(
            '/',
            <PromotedBrandWithData
                creativeImageUrl="https://example.com/banner.jpg"
                creativeAlt="alt"
                brandCategoryId="harbor-fizz"
            />
        );
        expect(container.firstChild).toBeNull();
    });

    test('returns null when creativeImageUrl is missing', () => {
        const { container } = renderWithRouter(
            '/',
            <PromotedBrandWithData brandName="Harbor Fizz" creativeAlt="alt" brandCategoryId="harbor-fizz" />
        );
        expect(container.firstChild).toBeNull();
    });

    test('returns null when brandCategoryId is missing', () => {
        const { container } = renderWithRouter(
            '/',
            <PromotedBrandWithData
                brandName="Harbor Fizz"
                creativeImageUrl="https://example.com/banner.jpg"
                creativeAlt="alt"
            />
        );
        expect(container.firstChild).toBeNull();
    });

    test('returns null when ?offset=24 (paginated page)', () => {
        const { container } = renderWithRouter('/?offset=24', <PromotedBrandWithData {...baseProps} />);
        expect(container.firstChild).toBeNull();
    });

    test('returns null when ?page=2 (load-more SEO page)', () => {
        const { container } = renderWithRouter('/?page=2', <PromotedBrandWithData {...baseProps} />);
        expect(container.firstChild).toBeNull();
    });

    test('renders shelf when all required props present on page 1', () => {
        renderWithRouter('/', <PromotedBrandWithData {...baseProps} />);
        expect(document.querySelector('[data-slot="promoted-brand"]')).toBeInTheDocument();
    });

    test('renders nothing (shelf suppressed) when data has empty hits', () => {
        const { container } = renderWithRouter(
            '/',
            <PromotedBrandWithData
                {...baseProps}
                data={{ hits: [] } as unknown as Parameters<typeof PromotedBrandWithData>[0]['data']}
            />
        );
        expect(container.firstChild).toBeNull();
    });
});
