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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import CartDepartmentGroups from '@/components/cart-department-groups';
import type { CartDepartmentGroup } from '@/lib/cart/group-by-department';

const groups = [
    { id: 'produce', label: 'Produce', items: ['Apples', 'Carrots'] },
    { id: 'dairy', label: 'Dairy and eggs', items: ['Milk'] },
];

function DepartmentExample({
    groups: departments,
    defaultExpanded = true,
}: {
    groups: CartDepartmentGroup<string>[];
    defaultExpanded?: boolean;
}) {
    return (
        <CartDepartmentGroups
            groups={departments}
            defaultExpanded={defaultExpanded}
            renderItems={(items) => (
                <ul className="space-y-4">
                    {items.map((item) => (
                        <li key={item}>{item}</li>
                    ))}
                </ul>
            )}
        />
    );
}

const meta = {
    title: 'Cart/Department Groups',
    component: DepartmentExample,
    tags: ['autodocs', 'interaction'],
    parameters: { layout: 'padded' },
    args: { groups, defaultExpanded: true },
    argTypes: { groups: { control: false } },
} satisfies Meta<typeof DepartmentExample>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Single: Story = { args: { groups: [groups[0]] } };
export const Multiple: Story = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        const summary = canvas.getByRole('heading', { name: 'Produce' }).closest('summary')!;
        await expect(summary.closest('details')).toHaveAttribute('open');
        await userEvent.click(summary);
        await expect(summary.closest('details')).not.toHaveAttribute('open');
    },
};
export const Collapsed: Story = { args: { defaultExpanded: false } };
