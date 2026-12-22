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
import { type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import type { ShopperProducts } from '@/scapi';
import DefaultLayout, { loader, shouldRevalidate } from './_app';
import { AllProvidersWrapper } from '@/test-utils/context-provider';

const NAVIGATION_FIELDS_SELECT_ROOT =
    'id,name,slug,onlineSubCategoriesCount,c_showInMenu,c_headerMenuBanner,c_slotBannerImage,c_headerMenuOrientation';
const NAVIGATION_FIELDS_SELECT_SUB = 'id,name,slug,onlineSubCategoriesCount,c_showInMenu';
const { mockLogger, mockNavigationConfig } = vi.hoisted(() => ({
    mockLogger: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    },
    mockNavigationConfig: {
        rootCategoryId: 'root',
        maxDepth: 2,
        filter: {
            enabled: true,
            attribute: 'c_showInMenu',
            requireOnline: true,
        },
    },
}));

vi.mock('@/lib/api/categories.server', () => ({
    fetchCategory: vi.fn(),
    fetchCategoriesByIds: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/page-designer/component-loader.server', () => ({
    fetchComponentWithComponentData: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/components/region/embedded-component-region', () => ({
    EmbeddedComponentRegion: ({
        component,
        regionId,
        critical,
    }: {
        component: unknown;
        regionId: string;
        critical?: boolean;
    }) => (
        <div
            data-testid="embedded-component-region"
            data-region-id={regionId}
            data-has-component={component == null ? 'false' : 'true'}
            data-critical={critical ? 'true' : 'false'}
        />
    ),
}));

vi.mock('@/components/header', () => ({
    default: ({ children, announcementSlot }: { children?: ReactNode; announcementSlot?: ReactNode }) => (
        <header data-testid="header" data-has-announcement-slot={announcementSlot ? 'true' : 'false'}>
            {announcementSlot}
            {children}
        </header>
    ),
}));

vi.mock('@/components/footer', () => ({
    default: () => <footer data-testid="footer">Footer</footer>,
}));

vi.mock('@/components/navigation-menu-mega', () => ({
    default: ({
        resolve,
        defer,
        itemsFilter,
        megaMenu,
    }: {
        resolve?: unknown;
        defer?: unknown;
        itemsFilter?: string;
        megaMenu?: { contentField?: string; imageField?: string; orientationField?: string };
    }) => (
        <nav
            data-testid="navigation-menu-mega"
            data-has-resolve={!!resolve}
            data-has-defer={!!defer}
            data-items-filter={itemsFilter}
            data-content-field={megaMenu?.contentField}
            data-image-field={megaMenu?.imageField}
            data-orientation-field={megaMenu?.orientationField}>
            Navigation
        </nav>
    ),
}));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => mockLogger),
}));

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>();
    return {
        ...actual,
        getConfig: vi.fn(() => ({
            pages: {
                navigation: mockNavigationConfig,
            },
        })),
        useConfig: vi.fn(() => ({
            auth: { clientContextTokenEnabled: false },
            pages: {
                navigation: mockNavigationConfig,
            },
        })),
    };
});

describe('_app.tsx - Default Layout Route', () => {
    const mockCategory: ShopperProducts.schemas['Category'] = {
        id: 'root',
        name: 'Root Category',
    };

    const mockSubCategories: ShopperProducts.schemas['Category'][] = [
        { id: 'sub1', name: 'Sub Category 1' },
        { id: 'sub2', name: 'Sub Category 2' },
    ];

    beforeEach(async () => {
        vi.clearAllMocks();
        // The real fetchers always return a promise; the loader now chains `.catch()` on the header
        // and subcategory promises, so give the auto-mocks a default resolved value. Individual tests
        // override these as needed.
        const { fetchCategoriesByIds } = await import('@/lib/api/categories.server');
        const { fetchComponentWithComponentData } = await import('@/lib/page-designer/component-loader.server');
        vi.mocked(fetchComponentWithComponentData).mockResolvedValue(null as never);
        vi.mocked(fetchCategoriesByIds).mockResolvedValue([]);
    });

    describe('rendering', () => {
        it('should render Header, main content area, and Footer', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                    }),
                    children: [
                        {
                            index: true,
                            Component: () => <div data-testid="child-content">Child Route Content</div>,
                        },
                    ],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                // Verify layout structure
                expect(screen.getByTestId('header')).toBeInTheDocument();
                expect(screen.getByTestId('footer')).toBeInTheDocument();
                expect(screen.getByTestId('navigation-menu-mega')).toBeInTheDocument();

                // Verify child content is rendered via Outlet
                expect(screen.getByTestId('child-content')).toBeInTheDocument();
            });
        });

        it('renders the header announcement as a critical region', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                        headerComponent: Promise.resolve({ id: 'header-component' }),
                    }),
                    children: [{ index: true, Component: () => <div /> }],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            const region = await screen.findByTestId('embedded-component-region');
            expect(region).toHaveAttribute('data-region-id', 'announcement');
            expect(region).toHaveAttribute('data-has-component', 'true');
            expect(region).toHaveAttribute('data-critical', 'true');
        });

        it('should render main element with correct styling', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                    }),
                    children: [
                        {
                            index: true,
                            Component: () => <div>Content</div>,
                        },
                    ],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                const main = screen.getByRole('main');
                expect(main).toBeInTheDocument();
                expect(main).toHaveClass('grow', 'pt-8');
                // With no `handle.ui`, both padding data-attributes are emitted
                // as "false" (deterministic SSR output, no missing attribute).
                expect(main).toHaveAttribute('data-has-top-padding', 'false');
                expect(main).toHaveAttribute('data-hero-bleed', 'false');
            });
        });

        it('reflects handle.ui.main.hasTopPadding onto <main> at render (SSR, no post-hydration shift)', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                    }),
                    children: [
                        {
                            index: true,
                            // The leaf route declares the padding config; the
                            // shell must reflect it onto <main> during render so
                            // the padding ships in the SSR'd HTML rather than
                            // being added by a client effect (which caused CLS).
                            handle: { ui: { main: { hasTopPadding: true } } },
                            Component: () => <div>Content</div>,
                        },
                    ],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                const main = screen.getByRole('main');
                expect(main).toHaveAttribute('data-has-top-padding', 'true');
                expect(main).toHaveAttribute('data-hero-bleed', 'false');
            });
        });

        it('reflects handle.ui.header.transparentOnLoad onto <main> as data-hero-bleed at render', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                    }),
                    children: [
                        {
                            index: true,
                            handle: { ui: { header: { transparentOnLoad: true } } },
                            Component: () => <div>Content</div>,
                        },
                    ],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                const main = screen.getByRole('main');
                expect(main).toHaveAttribute('data-hero-bleed', 'true');
                expect(main).toHaveAttribute('data-has-top-padding', 'false');
            });
        });

        it('should pass category data to CategoryNavigationMenuMega', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                    }),
                    children: [
                        {
                            index: true,
                            Component: () => <div>Content</div>,
                        },
                    ],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                const nav = screen.getByTestId('navigation-menu-mega');
                expect(nav).toHaveAttribute('data-has-resolve', 'true');
                expect(nav).toHaveAttribute('data-has-defer', 'true');
                expect(nav).toHaveAttribute('data-items-filter', 'c_showInMenu');
                expect(nav).toHaveAttribute('data-content-field', 'c_headerMenuBanner');
                expect(nav).toHaveAttribute('data-image-field', 'c_slotBannerImage');
                expect(nav).toHaveAttribute('data-orientation-field', 'c_headerMenuOrientation');
            });
        });

        it('should handle missing root loader data gracefully', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        // No root or subs data
                    }),
                    children: [
                        {
                            index: true,
                            Component: () => <div data-testid="child-content">Content</div>,
                        },
                    ],
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                // Layout should still render
                expect(screen.getByTestId('header')).toBeInTheDocument();
                expect(screen.getByTestId('footer')).toBeInTheDocument();
                expect(screen.getByTestId('child-content')).toBeInTheDocument();

                // Navigation should render but without data
                const nav = screen.getByTestId('navigation-menu-mega');
                expect(nav).toHaveAttribute('data-has-resolve', 'false');
                expect(nav).toHaveAttribute('data-has-defer', 'false');
            });
        });

        it('should preserve category refs across re-renders', async () => {
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: DefaultLayout,
                    loader: () => ({
                        root: Promise.resolve(mockCategory),
                        subs: Promise.resolve(mockSubCategories),
                    }),
                    children: [
                        {
                            index: true,
                            Component: () => <div>Content</div>,
                        },
                    ],
                },
            ]);

            const { rerender } = render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            await waitFor(() => {
                // First render should have data
                expect(screen.getByTestId('navigation-menu-mega')).toHaveAttribute('data-has-resolve', 'true');
            });

            // Re-render should preserve the refs
            rerender(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );
            await waitFor(() => {
                expect(screen.getByTestId('navigation-menu-mega')).toHaveAttribute('data-has-resolve', 'true');
            });
        });
    });

    describe('shouldRevalidate', () => {
        it('should always return false to prevent revalidation', () => {
            expect(shouldRevalidate()).toBe(false);
        });
    });

    describe('loader', () => {
        it('should load root category with level 1', async () => {
            const { fetchCategory } = await import('@/lib/api/categories.server');
            const mockFetchCategory = vi.mocked(fetchCategory);

            const mockRootCategory: ShopperProducts.schemas['Category'] = {
                id: 'root',
                name: 'Root',
                categories: [],
            };

            mockFetchCategory.mockResolvedValue(mockRootCategory);

            const mockContext = {} as any;
            const result = loader({ context: mockContext, request: new Request('https://example.test/') } as any);

            expect(mockFetchCategory).toHaveBeenCalledWith(mockContext, 'root', 1, {
                select: NAVIGATION_FIELDS_SELECT_ROOT,
                personalized: 'none',
            });
            expect(result).toHaveProperty('root');
            expect(result).toHaveProperty('subs');
            expect(result).not.toHaveProperty('itemsFilter');
            expect(result).not.toHaveProperty('megaMenu');
            expect(result).toHaveProperty('headerComponent');

            const rootCategory = await result.root;
            expect(rootCategory).toEqual(mockRootCategory);
        });

        it('degrades to empty navigation when the root category request fails', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const navigationError = new Error('Shopper Products unavailable');
            vi.mocked(fetchCategory).mockRejectedValue(navigationError);

            const result = loader({
                context: {} as any,
                request: new Request('https://example.test/'),
            } as any);

            await expect(result.root).resolves.toEqual({ id: 'root', categories: [] });
            await expect(result.subs).resolves.toEqual([]);
            expect(fetchCategoriesByIds).not.toHaveBeenCalled();
            expect(mockLogger.error).toHaveBeenCalledWith('AppLayout: root navigation fetch failed', {
                error: navigationError,
                rootCategoryId: 'root',
            });
        });

        it('degrades to root navigation when the subcategory request fails', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const navigationError = new Error('Shopper Products unavailable');
            const mockRootCategory: ShopperProducts.schemas['Category'] = {
                id: 'root',
                name: 'Root',
                categories: [{ id: 'cat1', name: 'Category 1', onlineSubCategoriesCount: 1, c_showInMenu: true }],
            };
            vi.mocked(fetchCategory).mockResolvedValue(mockRootCategory);
            vi.mocked(fetchCategoriesByIds).mockRejectedValue(navigationError);

            const result = loader({
                context: {} as any,
                request: new Request('https://example.test/'),
            } as any);

            await expect(result.root).resolves.toEqual(mockRootCategory);
            await expect(result.subs).resolves.toEqual([]);
            expect(mockLogger.warn).toHaveBeenCalledWith('AppLayout: subcategory navigation fetch failed', {
                error: navigationError,
                rootCategoryId: 'root',
            });
        });

        it('should fetch header embedded component data with componentId="header"', async () => {
            const { fetchCategory } = await import('@/lib/api/categories.server');
            const { fetchComponentWithComponentData } = await import('@/lib/page-designer/component-loader.server');
            const mockFetchCategory = vi.mocked(fetchCategory);
            const mockFetchComponent = vi.mocked(fetchComponentWithComponentData);

            mockFetchCategory.mockResolvedValue({ id: 'root', name: 'Root', categories: [] });
            mockFetchComponent.mockResolvedValue({ id: 'header-component' } as never);

            const mockContext = {} as any;
            const request = new Request('https://example.test/');
            const result = loader({ context: mockContext, request } as any);

            // The loader fetches two embedded components: the header and the mega menu.
            expect(mockFetchComponent).toHaveBeenCalledTimes(2);
            const headerCall = mockFetchComponent.mock.calls.find(([, options]) => options?.componentId === 'header');
            expect(headerCall).toBeDefined();
            expect(headerCall?.[0]).toMatchObject({ context: mockContext, request, params: {} });

            const headerComponent = await result.headerComponent;
            expect(headerComponent).toEqual({ id: 'header-component' });
        });

        it('does not request subcategories or mega-menu content in top-level-only mode', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const { fetchComponentWithComponentData } = await import('@/lib/page-designer/component-loader.server');
            vi.mocked(fetchCategory).mockResolvedValue({
                id: 'root',
                categories: [{ id: 'produce', c_showInMenu: true, onlineSubCategoriesCount: 3 }],
            });
            vi.mocked(fetchComponentWithComponentData).mockResolvedValue(null);
            const previousDepth = mockNavigationConfig.maxDepth;
            mockNavigationConfig.maxDepth = 1;
            try {
                const result = loader({ context: {}, request: new Request('https://example.test/') } as never);
                expect(await result.subs).toEqual([]);
                expect(await result.megaMenuComponent).toBeNull();
                expect(fetchCategoriesByIds).not.toHaveBeenCalled();
                expect(fetchComponentWithComponentData).toHaveBeenCalledTimes(1);
                expect(fetchComponentWithComponentData).toHaveBeenCalledWith(expect.anything(), {
                    componentId: 'header',
                });
            } finally {
                mockNavigationConfig.maxDepth = previousDepth;
            }
        });

        it('should fetch mega-menu embedded component data with componentId="mega-menu"', async () => {
            const { fetchCategory } = await import('@/lib/api/categories.server');
            const { fetchComponentWithComponentData } = await import('@/lib/page-designer/component-loader.server');
            const mockFetchCategory = vi.mocked(fetchCategory);
            const mockFetchComponent = vi.mocked(fetchComponentWithComponentData);

            mockFetchCategory.mockResolvedValue({ id: 'root', name: 'Root', categories: [] });
            mockFetchComponent.mockImplementation((_args, { componentId }) =>
                Promise.resolve({ id: `${componentId}-component` } as never)
            );

            const mockContext = {} as any;
            const request = new Request('https://example.test/');
            const result = loader({ context: mockContext, request } as any);

            const megaMenuCall = mockFetchComponent.mock.calls.find(
                ([, options]) => options?.componentId === 'mega-menu'
            );
            expect(megaMenuCall).toBeDefined();
            expect(megaMenuCall?.[0]).toMatchObject({ context: mockContext, request, params: {} });

            const megaMenuComponent = await result.megaMenuComponent;
            expect(megaMenuComponent).toEqual({ id: 'mega-menu-component' });
        });

        it('degrades to empty embedded regions when their requests fail', async () => {
            const { fetchCategory } = await import('@/lib/api/categories.server');
            const { fetchComponentWithComponentData } = await import('@/lib/page-designer/component-loader.server');
            const componentError = new Error('Shopper Experience unavailable');
            vi.mocked(fetchCategory).mockResolvedValue({ id: 'root', categories: [] });
            vi.mocked(fetchComponentWithComponentData).mockRejectedValue(componentError);

            const result = loader({
                context: {} as any,
                request: new Request('https://example.test/'),
            } as any);

            await expect(result.headerComponent).resolves.toBeNull();
            await expect(result.megaMenuComponent).resolves.toBeNull();
            expect(mockLogger.warn).toHaveBeenCalledWith('AppLayout: embedded component fetch failed', {
                componentId: 'header',
                error: componentError,
            });
            expect(mockLogger.warn).toHaveBeenCalledWith('AppLayout: embedded component fetch failed', {
                componentId: 'mega-menu',
                error: componentError,
            });
        });

        it('should propagate null when fetchComponentWithComponentData resolves to null', async () => {
            const { fetchCategory } = await import('@/lib/api/categories.server');
            const { fetchComponentWithComponentData } = await import('@/lib/page-designer/component-loader.server');
            vi.mocked(fetchCategory).mockResolvedValue({ id: 'root', name: 'Root', categories: [] });
            vi.mocked(fetchComponentWithComponentData).mockResolvedValue(null);

            const result = loader({
                context: {} as any,
                request: new Request('https://example.test/'),
            } as any);

            await expect(result.headerComponent).resolves.toBeNull();
        });

        it('should fetch subcategories for categories with onlineSubCategoriesCount > 0 in a single batch call', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const mockFetchCategory = vi.mocked(fetchCategory);
            const mockFetchCategoriesByIds = vi.mocked(fetchCategoriesByIds);

            const mockRootCategory: ShopperProducts.schemas['Category'] = {
                id: 'root',
                name: 'Root',
                categories: [
                    { id: 'cat1', name: 'Category 1', onlineSubCategoriesCount: 3, c_showInMenu: true },
                    { id: 'cat2', name: 'Category 2', onlineSubCategoriesCount: 0, c_showInMenu: true },
                    { id: 'cat3', name: 'Category 3', onlineSubCategoriesCount: 5, c_showInMenu: true },
                ],
            };

            const mockSubCategory1: ShopperProducts.schemas['Category'] = {
                id: 'cat1',
                name: 'Category 1',
                categories: [{ id: 'sub1', name: 'Sub 1' }],
            };

            const mockSubCategory3: ShopperProducts.schemas['Category'] = {
                id: 'cat3',
                name: 'Category 3',
                categories: [{ id: 'sub3', name: 'Sub 3' }],
            };

            mockFetchCategory.mockResolvedValue(mockRootCategory);
            // The API is not guaranteed to respond in the requested id order; the loader must not depend on it.
            mockFetchCategoriesByIds.mockResolvedValue([mockSubCategory3, mockSubCategory1]);

            const mockContext = {} as any;
            const result = loader({ context: mockContext, request: new Request('https://example.test/') } as any);

            const subs = await result.subs;

            expect(mockFetchCategory).toHaveBeenCalledTimes(1);
            expect(mockFetchCategory).toHaveBeenCalledWith(mockContext, 'root', 1, {
                select: NAVIGATION_FIELDS_SELECT_ROOT,
                personalized: 'none',
            });
            expect(mockFetchCategoriesByIds).toHaveBeenCalledTimes(1);
            expect(mockFetchCategoriesByIds).toHaveBeenCalledWith(mockContext, ['cat1', 'cat3'], 2, {
                select: NAVIGATION_FIELDS_SELECT_SUB,
                personalized: 'none',
            });
            expect(subs).toEqual([mockSubCategory3, mockSubCategory1]);
        });

        it('should not fetch descendants for root categories hidden from navigation', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            vi.mocked(fetchCategory).mockResolvedValue({
                id: 'root',
                name: 'Root',
                categories: [
                    { id: 'visible', name: 'Visible', onlineSubCategoriesCount: 2, c_showInMenu: true },
                    { id: 'hidden', name: 'Hidden', onlineSubCategoriesCount: 2, c_showInMenu: false },
                ],
            });
            vi.mocked(fetchCategoriesByIds).mockResolvedValue([]);
            const mockContext = {} as any;
            const result = loader({ context: mockContext, request: new Request('https://example.test/') } as any);
            await result.subs;

            expect(fetchCategoriesByIds).toHaveBeenCalledWith(mockContext, ['visible'], 2, {
                select: NAVIGATION_FIELDS_SELECT_SUB,
                personalized: 'none',
            });
        });

        it('should handle root category without subcategories', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const mockFetchCategory = vi.mocked(fetchCategory);
            const mockFetchCategoriesByIds = vi.mocked(fetchCategoriesByIds);

            const mockRootCategory: ShopperProducts.schemas['Category'] = {
                id: 'root',
                name: 'Root',
                categories: [],
            };

            mockFetchCategory.mockResolvedValue(mockRootCategory);
            mockFetchCategoriesByIds.mockResolvedValue([]);

            const mockContext = {} as any;
            const result = loader({ context: mockContext, request: new Request('https://example.test/') } as any);

            const subs = await result.subs;

            expect(mockFetchCategory).toHaveBeenCalledTimes(1);
            expect(mockFetchCategoriesByIds).not.toHaveBeenCalled();
            expect(subs).toEqual([]);
        });

        it('should handle root category with undefined categories array', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const mockFetchCategory = vi.mocked(fetchCategory);
            const mockFetchCategoriesByIds = vi.mocked(fetchCategoriesByIds);

            const mockRootCategory: ShopperProducts.schemas['Category'] = {
                id: 'root',
                name: 'Root',
            };

            mockFetchCategory.mockResolvedValue(mockRootCategory);
            mockFetchCategoriesByIds.mockResolvedValue([]);

            const mockContext = {} as any;
            const result = loader({ context: mockContext, request: new Request('https://example.test/') } as any);

            const subs = await result.subs;

            expect(mockFetchCategory).toHaveBeenCalledTimes(1);
            expect(mockFetchCategoriesByIds).not.toHaveBeenCalled();
            expect(subs).toEqual([]);
        });

        it('should return promises that can be used for streaming', async () => {
            const { fetchCategory, fetchCategoriesByIds } = await import('@/lib/api/categories.server');
            const mockFetchCategory = vi.mocked(fetchCategory);
            const mockFetchCategoriesByIds = vi.mocked(fetchCategoriesByIds);

            const mockRootCategory: ShopperProducts.schemas['Category'] = {
                id: 'root',
                name: 'Root',
                categories: [{ id: 'cat1', name: 'Category 1', onlineSubCategoriesCount: 2, c_showInMenu: true }],
            };

            mockFetchCategory.mockResolvedValue(mockRootCategory);
            mockFetchCategoriesByIds.mockResolvedValue([]);

            const mockContext = {} as any;
            const result = loader({ context: mockContext, request: new Request('https://example.test/') } as any);

            expect(result.root).toBeInstanceOf(Promise);
            expect(result.subs).toBeInstanceOf(Promise);

            const rootResolved = await result.root;
            expect(rootResolved).toEqual(mockRootCategory);
        });
    });
});
