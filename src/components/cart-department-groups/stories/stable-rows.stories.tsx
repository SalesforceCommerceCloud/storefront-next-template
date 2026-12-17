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
import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import StableDepartmentRows from '@/components/cart-department-groups/stable-rows';

const items = [{ itemId: 'apple' }, { itemId: 'milk' }];
const products = {
    apple: { id: 'apple', primaryCategory: { id: 'produce', name: 'Produce' } },
    milk: { id: 'milk', primaryCategory: { id: 'dairy', name: 'Dairy' } },
};
const rows = items.map((item) => (
    <li key={item.itemId}>
        <label>
            {item.itemId}
            <input aria-label={item.itemId} defaultValue={item.itemId} className="border p-1" />
        </label>
    </li>
));

function DeferredDepartments() {
    const [loaded, setLoaded] = useState(false);
    return (
        <div className="space-y-4">
            <button type="button" className="underline" onClick={() => setLoaded(true)}>
                Load departments
            </button>
            <StableDepartmentRows
                items={items}
                rows={rows}
                productsByItemId={products}
                departmentOrder={loaded ? ['dairy', 'produce'] : []}
                otherLabel="Other"
                headingLevel={2}
            />
        </div>
    );
}

const meta = {
    title: 'Cart/Stable Department Rows',
    component: DeferredDepartments,
    tags: ['autodocs', 'interaction'],
    parameters: { layout: 'padded' },
} satisfies Meta<typeof DeferredDepartments>;
export default meta;
type Story = StoryObj<typeof meta>;

export const DeferredGrouping: Story = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        const apple = canvas.getByRole('textbox', { name: 'apple' });
        await userEvent.clear(apple);
        await userEvent.type(apple, 'edited');
        await userEvent.click(canvas.getByRole('button', { name: 'Load departments' }));
        await expect(canvas.getByRole('textbox', { name: 'apple' })).toBe(apple);
        await expect(apple).toHaveValue('edited');
        const disclosure = canvas.getByRole('button', { name: 'Produce' });
        await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
        await userEvent.click(disclosure);
        await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        await expect(apple).not.toBeVisible();
    },
};
