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
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { groupBasketItemsByDepartment } from '@/lib/cart/group-by-department';

vi.mock('@/lib/cart/group-by-department', { spy: true });
import StableDepartmentRows from './stable-rows';

const items = [{ itemId: 'apple' }, { itemId: 'milk' }];
const products = {
    apple: { id: 'apple', primaryCategory: { id: 'produce', name: 'Produce' } },
    milk: { id: 'milk', primaryCategory: { id: 'dairy', name: 'Dairy' } },
};
const rows = items.map((item) => (
    <li key={item.itemId}>
        <input aria-label={item.itemId} defaultValue={item.itemId} />
    </li>
));

describe('stable department rows', () => {
    it('provides jump links to the rendered departments and their item counts', () => {
        render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={['produce', 'dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        for (const label of ['Produce', 'Dairy']) {
            const link = screen.getByRole('link', { name: `${label} 1` });
            const target = decodeURIComponent((link.getAttribute('href') ?? '').slice(1));
            expect(document.getElementById(target)).toBe(screen.getByRole('heading', { name: label }));
        }
    });

    it('preserves controls and their values while changing actual DOM order', async () => {
        const user = userEvent.setup();
        const view = render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={[]}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        const apple = screen.getByRole('textbox', { name: 'apple' });
        await user.clear(apple);
        await user.type(apple, 'edited');
        view.rerender(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={['dairy', 'produce']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        expect(screen.getByRole('textbox', { name: 'apple' })).toBe(apple);
        expect(apple).toHaveValue('edited');
        expect(apple).toHaveFocus();
        expect(screen.getAllByRole('textbox').map((input) => input.getAttribute('aria-label'))).toEqual([
            'milk',
            'apple',
        ]);
        const list = screen.getByRole('list');
        expect(within(list).getAllByRole('listitem')).toHaveLength(5);
        expect(within(list).getByRole('heading', { name: 'Dairy' }).closest('li')).toHaveRole('listitem');
        expect(within(list).getByRole('heading', { name: 'Produce' }).closest('li')).toHaveRole('listitem');
    });

    it('keeps a focused row mounted when it enters an ungrouped unavailable section', async () => {
        const user = userEvent.setup();
        const common = {
            items,
            rows,
            productsByItemId: products,
            departmentOrder: ['produce', 'dairy'],
            otherLabel: 'Other',
            headingLevel: 2 as const,
        };
        const section = (available: typeof items, unavailable: typeof items) => [
            {
                id: 'unavailable',
                items: unavailable,
                description: 'Unavailable',
                groupByDepartment: false,
                rowClassName: 'bg-warning-bg',
            },
            { id: 'available', items: available },
        ];
        const view = render(<StableDepartmentRows {...common} sections={section(items, [])} />);
        const apple = screen.getByRole('textbox', { name: 'apple' });
        await user.clear(apple);
        await user.type(apple, 'edited');
        view.rerender(<StableDepartmentRows {...common} sections={section([items[1]], [items[0]])} />);
        expect(screen.getByRole('textbox', { name: 'apple' })).toBe(apple);
        expect(apple).toHaveFocus();
        expect(apple).toHaveValue('edited');
        expect(apple.closest('li')).toHaveClass('bg-warning-bg');
        expect(apple.closest('li')).toHaveAccessibleDescription('Unavailable');
        expect(screen.queryByRole('button', { name: 'Produce' })).not.toBeInTheDocument();
    });

    it('expands a collapsed destination when its incoming row holds focus', async () => {
        const user = userEvent.setup();
        const sameDepartment = {
            apple: products.apple,
            milk: { ...products.milk, primaryCategory: products.apple.primaryCategory },
        };
        const common = {
            items,
            rows,
            productsByItemId: sameDepartment,
            departmentOrder: ['produce'],
            otherLabel: 'Other',
            headingLevel: 2 as const,
        };
        const view = render(
            <StableDepartmentRows
                {...common}
                sections={[
                    { id: 'available', items: [items[0]] },
                    { id: 'unavailable', items: [items[1]], description: 'Unavailable' },
                ]}
            />
        );
        const disclosures = screen.getAllByRole('button', { name: 'Produce' });
        await user.click(disclosures[1]);
        const input = screen.getByRole('textbox', { name: 'apple' });
        input.focus();
        view.rerender(
            <StableDepartmentRows
                {...common}
                sections={[
                    { id: 'available', items: [] },
                    { id: 'unavailable', items, description: 'Unavailable' },
                ]}
            />
        );
        expect(screen.getByRole('textbox', { name: 'apple' })).toBe(input);
        expect(input).toHaveFocus();
        expect(screen.getByRole('button', { name: 'Produce' })).toHaveAttribute('aria-expanded', 'true');
        expect(input.closest('li')).toHaveAccessibleDescription(/Unavailable.*Produce/);
    });

    it('moves focus to a surviving row when a focused section control disappears', () => {
        const common = {
            items,
            rows,
            productsByItemId: products,
            departmentOrder: [],
            otherLabel: 'Other',
            headingLevel: 2 as const,
        };
        const view = render(
            <StableDepartmentRows
                {...common}
                sections={[
                    {
                        id: 'unavailable',
                        items: [items[0]],
                        header: <button type="button">Unavailable actions</button>,
                    },
                    { id: 'available', items: [items[1]] },
                ]}
            />
        );
        screen.getByRole('button', { name: 'Unavailable actions' }).focus();
        view.rerender(
            <StableDepartmentRows
                {...common}
                sections={[
                    { id: 'unavailable', items: [] },
                    { id: 'available', items },
                ]}
            />
        );
        expect(screen.queryByRole('button', { name: 'Unavailable actions' })).not.toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'apple' }).closest('li')).toHaveFocus();
    });

    it('exposes disclosure state and keeps hidden rows mounted', async () => {
        const user = userEvent.setup();
        render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={['produce', 'dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        const apple = screen.getByRole('textbox', { name: 'apple' });
        const button = screen.getByRole('button', { name: 'Produce' });
        expect(button).toHaveAttribute('aria-expanded', 'true');
        expect(button.getAttribute('aria-controls')).toContain(apple.closest('li')?.id);
        await user.click(button);
        expect(button).toHaveAttribute('aria-expanded', 'false');
        expect(apple).not.toBeVisible();
        const row = apple.closest('li');
        expect(row).not.toBeNull();
        if (!row) throw new Error('Expected a cart row');
        expect(within(row).getByLabelText('apple')).toBe(apple);
        await user.keyboard('{Enter}');
        expect(button).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('textbox', { name: 'apple' })).toBe(apple);
    });

    it('does not regroup when a department is collapsed or unchanged props rerender', async () => {
        const user = userEvent.setup();
        const spy = vi.mocked(groupBasketItemsByDepartment);
        spy.mockClear();
        const order = ['produce', 'dairy'];
        const view = render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={order}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        expect(spy).toHaveBeenCalledTimes(1);
        await user.click(screen.getByRole('button', { name: 'Produce' }));
        view.rerender(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={order}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('keeps a merchant department independent from the Other fallback', async () => {
        const user = userEvent.setup();
        const customProducts = {
            apple: { id: 'apple', primaryCategory: { id: '__other__', name: 'Merchant department' } },
        };
        render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={customProducts}
                departmentOrder={['__other__']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        const merchant = screen.getByRole('button', { name: 'Merchant department' });
        const other = screen.getByRole('button', { name: 'Other' });
        await user.click(merchant);
        expect(merchant).toHaveAttribute('aria-expanded', 'false');
        expect(other).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('textbox', { name: 'milk' })).toBeVisible();
    });

    it('restores focus to a surviving row when the focused department disappears', async () => {
        const user = userEvent.setup();
        const view = render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={['produce', 'dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        await user.click(screen.getByRole('button', { name: 'Produce' }));
        expect(screen.getByRole('button', { name: 'Produce' })).toHaveFocus();
        view.rerender(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={[]}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        expect(screen.getByRole('textbox', { name: 'apple' }).closest('li')).toHaveFocus();
    });

    it('focuses a surviving group when all remaining rows are collapsed', async () => {
        const user = userEvent.setup();
        const view = render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={['produce', 'dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        const dairy = screen.getByRole('button', { name: 'Dairy' });
        await user.click(dairy);
        await user.click(screen.getByRole('button', { name: 'Produce' }));
        view.rerender(
            <StableDepartmentRows
                items={[items[1]]}
                rows={[rows[1]]}
                productsByItemId={products}
                departmentOrder={['dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        expect(dairy).toHaveFocus();
    });

    it('opens a collapsed destination when the focused row moves into it', async () => {
        const user = userEvent.setup();
        const view = render(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={['produce', 'dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        const dairy = screen.getByRole('button', { name: 'Dairy' });
        await user.click(dairy);
        const apple = screen.getByRole('textbox', { name: 'apple' });
        await user.click(apple);
        const changed = { ...products, apple: { id: 'apple', primaryCategory: { id: 'dairy', name: 'Dairy' } } };
        view.rerender(
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={changed}
                departmentOrder={['produce', 'dairy']}
                otherLabel="Other"
                headingLevel={2}
            />
        );
        expect(screen.getByRole('textbox', { name: 'apple' })).toBe(apple);
        expect(apple).toHaveFocus();
        expect(dairy).toHaveAttribute('aria-expanded', 'true');
    });
});
