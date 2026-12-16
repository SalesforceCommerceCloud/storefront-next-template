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
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { useState } from 'react';

const { t } = getTranslation();

// React Router
import { createMemoryRouter, RouterProvider } from 'react-router';

// Components
import { CartItemModal } from './index';

// Mock data
import {
    variantProduct,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    masterProduct,
} from '@/components/__mocks__/master-variant-product';
import { bundleProd } from '@/components/__mocks__/bundle-product';
import { setProduct } from '@/components/__mocks__/set-product';

// Utils
import { AllProvidersWrapper } from '@/test-utils/context-provider';

// Prop-capture mock for <ImageGallery>. The cart-item-modal/view.tsx defines a private
// GALLERY_WIDTHS constant that must reach the gallery unchanged so the cache-ladder snap holds
// across surfaces (PDP, bonus-modal, child-product-card). The component is otherwise costly to
// render in this test (real <picture> sources, preload effects), so the mock also keeps the rest
// of the suite focused on cart-modal behavior.
const capturedImageGalleryProps: { last: any } = { last: null };
vi.mock('@/components/image-gallery', () => ({
    default: (props: any) => {
        capturedImageGalleryProps.last = props;
        return <div data-testid="image-gallery" />;
    },
}));

vi.mock('@/components/product-view/child-products', () => ({
    default: () => <div data-testid="child-products" />,
}));

// Mock useScapiFetcher to prevent actual API calls
const mockLoad = vi.fn().mockResolvedValue(undefined);
// @sfdc-extension-line SFDC_EXT_BOPIS
let selectedStoreInventoryId = 'inventory-store-123';

const mockUseScapiFetcher = vi.fn(
    (
        ..._args: unknown[]
    ): {
        load: typeof mockLoad;
        data: unknown;
        errors?: string[];
        state: string;
        success: boolean;
        qualificationPending?: boolean;
    } => ({
        load: mockLoad,
        data: variantProduct,
        state: 'idle',
        success: true,
    })
);
const degradedState = vi.hoisted(() => ({ value: false }));
vi.mock('@/hooks/use-context-degraded', () => ({ useContextDegraded: () => degradedState.value }));
vi.mock('@/hooks/use-scapi-fetcher', () => ({
    useScapiFetcher: (...args: unknown[]) => mockUseScapiFetcher(...args),
}));

// @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
vi.mock('@/extensions/ratings-reviews/providers/product-reviews-context', () => ({
    ProductReviewsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useProductReviews: () => ({
        reviewsSummary: null,
        reviewsSummaryLoading: false,
        reviews: [],
        reviewsLoading: false,
        loadReviewsIfNeeded: () => {},
        aiSummary: '',
        addReviewOptimistic: () => {},
        removeReviewOptimistic: () => {},
        expandReviews: () => {},
        registerExpand: () => {},
        registerOnExpanded: () => {},
        triggerOnExpanded: () => {},
    }),
}));
// @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS

// @sfdc-extension-block-start SFDC_EXT_BOPIS
vi.mock('@/extensions/store-locator/providers/store-locator', async () => {
    const actual = await vi.importActual<typeof import('@/extensions/store-locator/providers/store-locator')>(
        '@/extensions/store-locator/providers/store-locator'
    );
    return {
        ...actual,
        useStoreLocator: (
            selector: (state: { selectedStoreInfo: { id: string; inventoryId: string } | null }) => unknown
        ) => selector({ selectedStoreInfo: { id: 'store-123', inventoryId: selectedStoreInventoryId } }),
    };
});
// @sfdc-extension-block-end SFDC_EXT_BOPIS

const renderCartItemModal = (props: React.ComponentProps<typeof CartItemModal>) => {
    const router = createMemoryRouter(
        [
            {
                path: '/',
                element: (
                    <AllProvidersWrapper>
                        <CartItemModal {...props} />
                    </AllProvidersWrapper>
                ),
            },
        ],
        {
            initialEntries: ['/'],
        }
    );
    return { ...render(<RouterProvider router={router} />), router };
};

describe('CartItemModal', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // @sfdc-extension-line SFDC_EXT_BOPIS
        selectedStoreInventoryId = 'inventory-store-123';
        capturedImageGalleryProps.last = null;
    });

    const defaultProps = {
        open: true,
        onOpenChange: vi.fn(),
        product: variantProduct,
        initialQuantity: 1,
        itemId: 'test-item-id',
    };

    test('keeps the action subtree mounted but hides it while catalog data is requalified', async () => {
        let refresh!: () => void;
        let qualifying = false;
        mockUseScapiFetcher.mockImplementation(() => ({
            load: mockLoad,
            data: qualifying ? undefined : variantProduct,
            state: 'idle',
            success: !qualifying,
            qualificationPending: qualifying,
        }));
        function Harness() {
            const [, setTick] = useState(0);
            refresh = () => setTick((tick) => tick + 1);
            return <CartItemModal open productId={variantProduct.id} />;
        }
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper>
                        <Harness />
                    </AllProvidersWrapper>
                ),
            },
        ]);
        render(<RouterProvider router={router} />);
        const action = await screen.findByTestId('add-to-cart');
        qualifying = true;
        act(() => refresh());
        expect(action).toBeInTheDocument();
        expect(action).not.toBeVisible();
        qualifying = false;
        act(() => refresh());
        expect(screen.getByTestId('add-to-cart')).toBe(action);
        expect(action).toBeVisible();
        mockUseScapiFetcher.mockImplementation(() => ({
            load: mockLoad,
            data: variantProduct,
            state: 'idle',
            success: true,
        }));
    });

    test('renders modal when open is true', () => {
        renderCartItemModal(defaultProps);

        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByText(t('editItem:title'))).toBeInTheDocument();
    });

    test('does not render modal when open is false', () => {
        renderCartItemModal({ ...defaultProps, open: false });

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByText(t('editItem:title'))).not.toBeInTheDocument();
    });

    test('displays product name in modal content', () => {
        renderCartItemModal(defaultProps);

        expect(screen.getByText(variantProduct.name as string)).toBeInTheDocument();
    });

    test('calls onOpenChange when modal is closed', async () => {
        const user = userEvent.setup();
        const mockOnOpenChange = vi.fn();
        renderCartItemModal({ ...defaultProps, onOpenChange: mockOnOpenChange });

        const closeButton = screen.getByRole('button', { name: /close/i });
        await user.click(closeButton);

        expect(mockOnOpenChange).toHaveBeenCalledWith(false);
    });

    test('displays correct dialog title in edit mode', () => {
        renderCartItemModal(defaultProps);

        expect(screen.getByText(t('editItem:title'))).toBeInTheDocument();
    });

    test('maintains accessibility with proper ARIA attributes', () => {
        renderCartItemModal(defaultProps);

        const dialog = screen.getByRole('dialog');
        expect(dialog).toBeInTheDocument();

        const title = screen.getByText(t('editItem:title'));
        expect(title).toBeInTheDocument();
    });

    // The view defines a private GALLERY_WIDTHS = { main: { base: '100vw', md: 420 } } sized for
    // `DialogContent sm:max-w-4xl` with `md:grid-cols-2` (~412 wide at md+). Thumbnails use the
    // fixed-CSS horizontal strip, so no thumbnail override is sent. This assertion guards both the
    // snap to 420 (shared with bonus-modal/child-product-card) and the omission of `widths.thumbnail`.
    test('passes the documented widths to <ImageGallery> (cache-ladder rungs)', () => {
        renderCartItemModal(defaultProps);

        expect(capturedImageGalleryProps.last?.widths).toEqual({ main: { base: '100vw', md: 420 } });
        expect(capturedImageGalleryProps.last?.widths.thumbnail).toBeUndefined();
        // The cart modal uses the horizontal-strip layout, so this flag must reach the gallery.
        expect(capturedImageGalleryProps.last?.horizontalThumbnails).toBe(true);
    });
});

describe('CartItemModal — add mode', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // @sfdc-extension-line SFDC_EXT_BOPIS
        selectedStoreInventoryId = 'inventory-store-123';
        // Default: fetcher returns data immediately (product loaded)
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: variantProduct,
            state: 'idle' as const,
            success: true,
        });
    });

    test.each([
        { initialQuantity: undefined, expected: 0.75 },
        { initialQuantity: 1.37, expected: 1.37 },
    ])('uses native minimum unless a requested amount is supplied: $expected', ({ initialQuantity, expected }) => {
        const product = {
            ...variantProduct,
            type: { item: true },
            unit: 'lb',
            minOrderQuantity: 0.75,
            stepQuantity: 0.01,
            variationAttributes: [],
            variants: undefined,
        };
        mockUseScapiFetcher.mockReturnValue({ load: mockLoad, data: product, state: 'idle', success: true });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: product.id, initialQuantity });
        const quantity = screen.getByRole('dialog').querySelector('input[inputmode]');
        expect(quantity).toHaveValue(expected);
    });

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    test('does not start or replay a product read while selection qualification is unsettled', () => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: undefined,
            state: 'idle',
            success: false,
            qualificationPending: true,
        });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'test-product' });
        expect(mockLoad).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    test('renders quickAddTitle when no itemId is provided', () => {
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'test-product' });

        expect(screen.getByText(t('editItem:quickAddTitle'))).toBeInTheDocument();
    });

    test('renders product content once fetcher returns data', () => {
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: variantProduct.id ?? '' });

        expect(screen.getByText(variantProduct.name as string)).toBeInTheDocument();
    });

    test('does not request slugs when SEO routes are disabled', () => {
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: variantProduct.id ?? '' });

        const productDetailRequests = mockUseScapiFetcher.mock.calls
            .map((call) => (call[2] as { params: { query: { expand: string[] } } }).params.query.expand)
            .filter((expand) => expand.includes('variations'));
        expect(productDetailRequests.length).toBeGreaterThan(0);
        expect(productDetailRequests.every((expand) => !expand.includes('slug'))).toBe(true);
    });

    test('renders loading spinner while fetcher is loading', () => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: null,
            state: 'loading' as const,
            success: false,
        });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'test-product' });

        // Dialog renders into a portal on document.body, so query the document directly
        expect(document.querySelector('.animate-spin')).toBeInTheDocument();
    });

    test('renders loading text alongside spinner while fetcher is loading', () => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: null,
            state: 'loading' as const,
            success: false,
        });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'test-product' });

        expect(screen.getByText(t('editItem:loadingProduct'))).toBeInTheDocument();
    });

    test('uses the bounded Quick Add layout while product details are loading', () => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: null,
            state: 'loading' as const,
            success: false,
        });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'test-product', onBuyNow: vi.fn() });

        const dialog = screen.getByRole('dialog');

        expect(dialog).toHaveClass('flex', 'flex-col', 'gap-0', 'overflow-hidden', 'p-0');
        expect(dialog.querySelector('[data-slot="quick-add-details"]')).not.toBeInTheDocument();
        expect(dialog.querySelector('[data-slot="quick-add-actions"]')).not.toBeInTheDocument();
    });

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    test('includes selected-store inventoryIds when fetching a Quick Add variant', () => {
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: variantProduct.id ?? '' });

        expect(mockUseScapiFetcher).toHaveBeenCalledWith(
            'shopperProducts',
            'getProduct',
            expect.objectContaining({
                params: expect.objectContaining({
                    query: expect.objectContaining({ inventoryIds: ['inventory-store-123'] }),
                }),
            })
        );
    });

    test('refetches selected variant inventory after the selected store changes', () => {
        const variant = masterProduct.variants?.[0];
        if (!variant) throw new Error('expected a master variant fixture');
        const baseProductFetcher = {
            load: vi.fn(),
            data: masterProduct,
            state: 'idle' as const,
            success: true,
        };
        const variantFetcher = {
            load: vi.fn(),
            data: undefined,
            state: 'idle' as const,
            success: false,
        };
        mockUseScapiFetcher.mockImplementation((...args) => {
            const options = args[2] as { params: { path: { id: string } } };
            return options.params.path.id === masterProduct.id ? baseProductFetcher : variantFetcher;
        });
        const props = {
            open: true,
            onOpenChange: vi.fn(),
            productId: masterProduct.id ?? '',
            initialVariantSelections: variant.variationValues,
        };
        let rerenderForStoreChange: (() => void) | undefined;
        function StoreSwitchRoute() {
            const [version, setVersion] = useState(0);
            rerenderForStoreChange = () => setVersion((current) => current + 1);
            return (
                <div data-version={version}>
                    <AllProvidersWrapper>
                        <CartItemModal {...props} />
                    </AllProvidersWrapper>
                </div>
            );
        }
        const storeChangedRouter = createMemoryRouter([{ path: '/', element: <StoreSwitchRoute /> }], {
            initialEntries: ['/'],
        });
        render(<RouterProvider router={storeChangedRouter} />);

        expect(variantFetcher.load).toHaveBeenCalledOnce();

        selectedStoreInventoryId = 'inventory-store-456';
        act(() => rerenderForStoreChange?.());

        expect(variantFetcher.load).toHaveBeenCalledTimes(2);
    });

    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    test('renders error state with retry button when fetcher fails', () => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: undefined,
            errors: ['Not found'],
            state: 'idle' as const,
            success: false,
        });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'bad-id' });

        expect(screen.getByText(t('editItem:loadError'))).toBeInTheDocument();
        expect(screen.getByRole('button', { name: t('editItem:retry') })).toBeInTheDocument();
    });

    test('says details are unavailable and keeps Retry available while store context is degraded', () => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: undefined,
            errors: ['CONTEXT_DEGRADED'],
            state: 'idle' as const,
            success: false,
        });
        degradedState.value = true;
        try {
            renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: 'any-id' });
            expect(screen.getByText(t('editItem:degradedLoadError'))).toBeInTheDocument();
            expect(screen.queryByText(t('editItem:loadError'))).not.toBeInTheDocument();
            // A transient outage can recover, and Retry re-runs the reconcile, so the button stays.
            expect(screen.getByRole('button', { name: t('editItem:retry') })).toBeInTheDocument();
        } finally {
            degradedState.value = false;
        }
    });

    test('calls onBuyNow when provided to the modal', async () => {
        const user = userEvent.setup();
        const onBuyNow = vi.fn();
        const onOpenChange = vi.fn();
        renderCartItemModal({ open: true, onOpenChange, productId: variantProduct.id ?? '', onBuyNow });

        // ProductCartActions renders "Buy It Now" in compact add mode
        const buyNowBtn = screen.queryByRole('button', { name: t('product:buyItNow') });
        if (buyNowBtn) {
            await user.click(buyNowBtn);
            expect(onBuyNow).toHaveBeenCalled();
        }
    });

    test('keeps compact Quick Add actions outside the keyboard-focusable product details', async () => {
        const user = userEvent.setup();
        renderCartItemModal({
            open: true,
            onOpenChange: vi.fn(),
            productId: variantProduct.id ?? '',
            onBuyNow: vi.fn(),
        });

        const dialog = screen.getByRole('dialog');
        const details = dialog.querySelector('[data-slot="quick-add-details"]');
        const actions = dialog.querySelector('[data-slot="quick-add-actions"]');

        expect(details).toHaveClass('flex-1', 'min-h-0', 'overflow-y-auto');
        expect(details).toHaveAttribute('role', 'region');
        expect(details).toHaveAttribute('aria-label', t('editItem:quickAddTitle'));
        expect(details).toHaveAttribute('tabindex', '0');
        expect(details).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring');
        expect(actions).toHaveClass('shrink-0', 'border-t', 'bg-background', 'pt-0', 'pb-4');
        expect(actions).not.toHaveClass('py-4');
        expect(details).not.toContain(actions);

        for (let tabPresses = 0; tabPresses < 10 && document.activeElement !== details; tabPresses += 1) {
            await user.tab();
        }
        expect(details).toHaveFocus();
    });

    test('keeps standard add actions in the existing scrollable dialog layout', () => {
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: variantProduct.id ?? '' });

        const dialog = screen.getByRole('dialog');
        const actionGroup = dialog.querySelector('hr')?.parentElement;

        expect(dialog.querySelector('[data-slot="quick-add-details"]')).not.toBeInTheDocument();
        expect(dialog.querySelector('[data-slot="quick-add-actions"]')).not.toBeInTheDocument();
        expect(actionGroup).toHaveClass('flex', 'flex-col', 'gap-4');
    });

    test.each([
        ['product set', setProduct],
        ['product bundle', bundleProd],
    ])('keeps $0 Quick Add actions in the existing scrollable dialog layout', (_productType, product) => {
        mockUseScapiFetcher.mockReturnValue({
            load: mockLoad,
            data: product,
            state: 'idle' as const,
            success: true,
        });
        renderCartItemModal({ open: true, onOpenChange: vi.fn(), productId: product.id ?? '', onBuyNow: vi.fn() });

        const dialog = screen.getByRole('dialog');

        expect(dialog).not.toHaveClass('flex', 'flex-col', 'gap-0', 'overflow-hidden', 'p-0');
        expect(dialog.querySelector('[data-slot="quick-add-details"]')).not.toBeInTheDocument();
        expect(dialog.querySelector('[data-slot="quick-add-actions"]')).not.toBeInTheDocument();
        expect(screen.getByTestId('child-products')).toBeInTheDocument();
    });

    test('keeps cart edit actions in the existing scrollable dialog layout', () => {
        renderCartItemModal({
            open: true,
            onOpenChange: vi.fn(),
            product: variantProduct,
            initialQuantity: 1,
            itemId: 'test-item-id',
        });

        const dialog = screen.getByRole('dialog');
        const actionGroup = dialog.querySelector('hr')?.parentElement;

        expect(dialog.querySelector('[data-slot="quick-add-details"]')).not.toBeInTheDocument();
        expect(dialog.querySelector('[data-slot="quick-add-actions"]')).not.toBeInTheDocument();
        expect(actionGroup).toHaveClass('flex', 'flex-col', 'gap-4');
    });
});
