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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { AddedToCartToast } from './index';
import type { AddedToCartProduct } from '@/hooks/added-to-cart-store';

const mockGetState = vi.fn<() => AddedToCartProduct | null>();
const mockGetServerState = vi.fn<() => null>(() => null);
const mockSubscribe = vi.fn(() => () => {});
const mockClear = vi.fn();

vi.mock('@/hooks/added-to-cart-store', () => ({
    subscribeAddedToCart: (...args: Parameters<typeof mockSubscribe>) => mockSubscribe(...args),
    getAddedToCartState: () => mockGetState(),
    getAddedToCartServerState: () => mockGetServerState(),
    clearAddedToCart: () => mockClear(),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, unknown>) => {
            if (opts?.productName) return `${String(opts.productName)} added to cart`;
            return key;
        },
    }),
}));

describe('AddedToCartToast', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mockGetState.mockReturnValue(null);
        mockClear.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('always renders the ARIA live region, empty when there is no notification', () => {
        mockGetState.mockReturnValue(null);
        const { container } = render(<AddedToCartToast />);
        expect(container.querySelector('[role="status"]')).toBeInTheDocument();
        expect(container.querySelector('p')).toBeNull();
        expect(container.querySelector('img')).toBeNull();
    });

    it('renders the product name when a notification is present', () => {
        mockGetState.mockReturnValue({ name: 'Blue Sneakers', imageUrl: null, seq: 1 });
        render(<AddedToCartToast />);
        expect(screen.getByText('Blue Sneakers added to cart')).toBeInTheDocument();
    });

    it('renders the product image when imageUrl is provided', () => {
        mockGetState.mockReturnValue({ name: 'Blue Sneakers', imageUrl: 'https://example.com/img.jpg', seq: 1 });
        const { container } = render(<AddedToCartToast />);
        const img = container.querySelector('img');
        expect(img).not.toBeNull();
        expect(img).toHaveAttribute('src', 'https://example.com/img.jpg');
    });

    it('does not render an image when imageUrl is null', () => {
        mockGetState.mockReturnValue({ name: 'Classic Watch', imageUrl: null, seq: 1 });
        const { container } = render(<AddedToCartToast />);
        expect(container.querySelector('img')).toBeNull();
    });

    it('calls clearAddedToCart after 3 seconds', () => {
        mockGetState.mockReturnValue({ name: 'Blue Sneakers', imageUrl: null, seq: 1 });
        render(<AddedToCartToast />);
        expect(mockClear).not.toHaveBeenCalled();
        act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(mockClear).toHaveBeenCalledOnce();
    });

    it('has an ARIA live region with correct attributes', () => {
        mockGetState.mockReturnValue({ name: 'Blue Sneakers', imageUrl: null, seq: 1 });
        render(<AddedToCartToast />);
        const region = screen.getByRole('status');
        expect(region).toHaveAttribute('aria-live', 'polite');
        expect(region).toHaveAttribute('aria-atomic', 'true');
    });
});
