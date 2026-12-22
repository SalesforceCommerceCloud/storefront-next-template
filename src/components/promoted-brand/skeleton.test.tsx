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
import { describe, test, expect, vi } from 'vitest';
import PromotedBrandSkeleton from './skeleton';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/components/ui/skeleton', () => ({
    Skeleton: ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
        <div data-testid="skeleton" className={className} {...props} />
    ),
}));

describe('PromotedBrandSkeleton', () => {
    test('renders with role="status"', () => {
        render(<PromotedBrandSkeleton />);
        expect(screen.getByRole('status')).toBeInTheDocument();
    });

    test('renders translated aria-label', () => {
        render(<PromotedBrandSkeleton />);
        expect(screen.getByRole('status')).toHaveAttribute('aria-label', 'promotedBrand.loadingLabel');
    });

    test('renders animate-pulse container', () => {
        const { container } = render(<PromotedBrandSkeleton />);
        expect(container.querySelector('.animate-pulse')).toBeInTheDocument();
    });

    test('renders skeleton placeholder elements', () => {
        render(<PromotedBrandSkeleton />);
        expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    });
});
