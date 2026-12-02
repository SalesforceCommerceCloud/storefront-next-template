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
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import TabBar from './index';
import defaultItems from '@/components/tab-bar/default-items';
import { useBasketSnapshot } from '@/providers/basket';
import type { ReactNode } from 'react';
import { ShoppingBag } from 'lucide-react';

vi.mock('@/providers/basket', () => ({
    useBasketSnapshot: vi.fn(),
}));

vi.mock('@/components/link', () => ({
    NavLink: ({
        children,
        className,
        'aria-label': ariaLabel,
        to,
    }: {
        children: ReactNode;
        className?: ((args: { isActive: boolean }) => string) | string;
        'aria-label'?: string;
        to: string;
    }) => (
        <a
            href={to}
            aria-label={ariaLabel}
            className={typeof className === 'function' ? className({ isActive: false }) : className}>
            {children}
        </a>
    ),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, unknown>) => {
            if (key === 'cartWithCount' && opts?.count !== undefined) {
                const count = Number(opts.count);
                return `Cart, ${count} item${count !== 1 ? 's' : ''}`;
            }
            if (opts?.defaultValue) return opts.defaultValue as string;
            return key;
        },
    }),
}));

describe('TabBar', () => {
    const mockUseBasketSnapshot = vi.mocked(useBasketSnapshot);

    beforeEach(() => {
        mockUseBasketSnapshot.mockReturnValue(null);
        document.body.style.paddingBottom = '';
    });

    it('renders nothing when items array is empty', () => {
        const { container } = render(<TabBar items={[]} />);
        expect(container.firstChild).toBeNull();
    });

    it('renders all default items', () => {
        mockUseBasketSnapshot.mockReturnValue(null);
        render(<TabBar />);
        // t() mock returns the key string for built-in ids; non-built-in items keep their label.
        // Importing defaultItems makes this test work for any vertical overlay.
        const BUILT_IN_IDS = new Set(['home', 'search', 'cart', 'account']);
        for (const item of defaultItems) {
            const expectedName = BUILT_IN_IDS.has(item.id) ? item.id : item.label;
            expect(screen.getByRole('link', { name: expectedName })).toBeInTheDocument();
        }
    });

    it('shows cart badge when count is greater than 0', () => {
        mockUseBasketSnapshot.mockReturnValue({
            basketId: 'b1',
            totalItemCount: 3,
            uniqueProductCount: 2,
            lastModified: '',
        });
        render(<TabBar />);
        expect(screen.getByText('3')).toBeInTheDocument();
    });

    it('updates cart aria-label to include item count when non-zero', () => {
        mockUseBasketSnapshot.mockReturnValue({
            basketId: 'b1',
            totalItemCount: 3,
            uniqueProductCount: 2,
            lastModified: '',
        });
        render(<TabBar />);
        expect(screen.getByRole('link', { name: 'Cart, 3 items' })).toBeInTheDocument();
    });

    it('hides cart badge when count is 0', () => {
        mockUseBasketSnapshot.mockReturnValue({
            basketId: 'b1',
            totalItemCount: 0,
            uniqueProductCount: 0,
            lastModified: '',
        });
        render(<TabBar />);
        expect(screen.queryByText('0')).toBeNull();
    });

    it('applies bottom padding to body on mount', () => {
        render(<TabBar />);
        // jsdom reports offsetHeight as 0, so the value will be "0px"
        expect(document.body.style.paddingBottom).toBe('0px');
    });

    it('removes body padding on unmount', () => {
        document.body.style.paddingBottom = '56px';
        const { unmount } = render(<TabBar />);
        unmount();
        expect(document.body.style.paddingBottom).toBe('');
    });

    it('renders custom items', () => {
        const customItems = [{ id: 'shop', label: 'Shop', to: '/shop', icon: <ShoppingBag /> }];
        render(<TabBar items={customItems} />);
        expect(screen.getByRole('link', { name: 'Shop' })).toBeInTheDocument();
    });
});
