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
import { expect, fn, userEvent, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import SelectBar, { type SelectBarProps } from '@/components/select-bar';

function SelectionExample(args: SelectBarProps) {
    const [active, setActive] = useState(args.active);
    const [selectedIds, setSelectedIds] = useState<string[]>([...args.selectedIds]);
    return (
        <SelectBar
            {...args}
            active={active}
            selectedIds={selectedIds}
            onActiveChange={setActive}
            onSelectionChange={setSelectedIds}>
            {(checkbox) => (
                <ul className="divide-y divide-border py-4">
                    {args.items.map((item) => (
                        <li key={item.id} className="flex items-center gap-3 py-4">
                            {checkbox(item.id)}
                            <span>{item.label}</span>
                        </li>
                    ))}
                </ul>
            )}
        </SelectBar>
    );
}

const items = [
    { id: 'apples', label: 'Apples' },
    { id: 'milk', label: 'Milk' },
    { id: 'bread', label: 'Bread' },
];
const meta = {
    title: 'Cart/Select Bar',
    component: SelectBar,
    tags: ['autodocs', 'interaction'],
    parameters: { layout: 'padded' },
    decorators: [(Story, context) => <Story key={`active-${String(context.args.active)}`} />],
    render: (args) => <SelectionExample {...args} />,
    args: {
        items,
        active: true,
        selectedIds: [],
        pending: false,
        labels: {
            select: 'Select items',
            cancel: 'Cancel',
            selectAll: 'Select all',
            action: 'Remove selected',
            selectedCount: (count: number) => `${count} selected`,
            selectItem: (label: string) => `Select ${label}`,
        },
        onActiveChange: fn(),
        onSelectionChange: fn(),
        onAction: fn(),
        children: () => null,
    },
    argTypes: {
        items: { control: false },
        selectedIds: { control: false },
        labels: { control: false },
        children: { control: false },
        onActiveChange: { control: false },
        onSelectionChange: { control: false },
        onAction: { control: false },
    },
} satisfies Meta<typeof SelectBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { args: { items: [] } };
export const NoneSelected: Story = {};
export const Partial: Story = {
    args: { selectedIds: ['apples'] },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('checkbox', { name: 'Select all' })).toHaveAttribute('aria-checked', 'mixed');
        await userEvent.click(canvas.getByRole('checkbox', { name: 'Select all' }));
        await expect(canvas.getByRole('status')).toHaveTextContent('3 selected');
        await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
        await expect(canvas.queryByRole('checkbox')).not.toBeInTheDocument();
    },
};
export const All: Story = { args: { selectedIds: items.map((item) => item.id) } };
export const Pending: Story = { args: { selectedIds: ['apples'], pending: true } };
export const Inactive: Story = { args: { active: false } };
