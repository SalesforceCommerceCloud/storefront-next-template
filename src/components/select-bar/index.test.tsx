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
import { describe, test, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SelectBar, { type SelectBarProps } from './index';

const items = [
    { id: 'line-1', label: 'Apples' },
    { id: 'line-2', label: 'Milk' },
];
const labels = {
    select: 'Select items',
    cancel: 'Cancel',
    selectAll: 'Select all',
    action: 'Remove selected',
    selectedCount: (count: number) => `${count} selected`,
    selectItem: (label: string) => `Select ${label}`,
};

function Harness({ onAction = () => {}, ...props }: Partial<SelectBarProps>) {
    const [active, setActive] = useState(props.active ?? false);
    const [selectedIds, setSelectedIds] = useState<string[]>([...(props.selectedIds ?? [])]);
    return (
        <SelectBar
            items={items}
            labels={labels}
            onActiveChange={setActive}
            onSelectionChange={setSelectedIds}
            {...props}
            active={active}
            selectedIds={selectedIds}
            onAction={onAction}>
            {(checkbox) => (
                <ul>
                    {(props.items ?? items).map((item) => (
                        <li key={item.id}>
                            {checkbox(item.id)}
                            <button type="button">{item.label}</button>
                        </li>
                    ))}
                </ul>
            )}
        </SelectBar>
    );
}

describe('SelectBar', () => {
    test('uses changing action labels without announcing that the visible item list collapses', async () => {
        const user = userEvent.setup();
        render(<Harness />);
        const list = screen.getByRole('list');
        const select = screen.getByRole('button', { name: 'Select items' });
        for (const attribute of ['aria-expanded', 'aria-controls', 'aria-pressed'])
            expect(select).not.toHaveAttribute(attribute);
        expect(list).toBeVisible();
        select.focus();
        await user.keyboard('[Enter]');
        const cancel = screen.getByRole('button', { name: 'Cancel' });
        expect(cancel).toBe(select);
        expect(cancel).toHaveFocus();
        for (const attribute of ['aria-expanded', 'aria-controls', 'aria-pressed'])
            expect(cancel).not.toHaveAttribute(attribute);
        expect(list).toBeVisible();
        expect(screen.getByRole('button', { name: 'Apples' })).toBeVisible();
        await user.keyboard('[Space]');
        expect(screen.getByRole('button', { name: 'Select items' })).toHaveFocus();
        expect(list).toBeVisible();
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    test('starts without checkboxes; enables selection and clears it on cancel and re-entry', async () => {
        const user = userEvent.setup();
        render(<Harness />);
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Select items' }));
        expect(screen.getByRole('button', { name: 'Remove selected' })).toBeDisabled();
        await user.click(screen.getByRole('checkbox', { name: 'Select Apples' }));
        expect(screen.getByRole('status')).toHaveTextContent('1 selected');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.getByRole('button', { name: 'Select items' })).toHaveFocus();
        await user.click(screen.getByRole('button', { name: 'Select items' }));
        expect(screen.getByRole('checkbox', { name: 'Select Apples' })).not.toBeChecked();
    });

    test('supports keyboard selection without selecting when a row control is activated', async () => {
        const user = userEvent.setup();
        render(<Harness active />);
        const checkbox = screen.getByRole('checkbox', { name: 'Select Apples' });
        checkbox.focus();
        await user.keyboard('[Space]');
        expect(checkbox).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Milk' }));
        expect(screen.getByRole('checkbox', { name: 'Select Milk' })).not.toBeChecked();
        checkbox.focus();
        await user.keyboard('[Space]');
        expect(checkbox).not.toBeChecked();
    });

    test('selects all and submits exactly one bulk callback with current line IDs', async () => {
        const onAction = vi.fn();
        const user = userEvent.setup();
        render(<Harness active onAction={onAction} />);
        await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
        expect(screen.getByRole('status')).toHaveTextContent('2 selected');
        await user.click(screen.getByRole('button', { name: 'Remove selected' }));
        expect(onAction).toHaveBeenCalledExactlyOnceWith(['line-1', 'line-2']);
        // The owner confirms success; simply dispatching an action must not discard a failed selection.
        expect(screen.getByRole('checkbox', { name: 'Select Apples' })).toBeChecked();
    });

    test('does not count or submit selections removed by basket revalidation', async () => {
        const onAction = vi.fn();
        const user = userEvent.setup();
        const view = render(<Harness active selectedIds={['line-1', 'line-2', 'stale']} onAction={onAction} />);
        view.rerender(<Harness active items={[items[1]]} onAction={onAction} />);
        expect(screen.getByRole('status')).toHaveTextContent('1 selected');
        await user.click(screen.getByRole('button', { name: 'Remove selected' }));
        expect(onAction).toHaveBeenCalledExactlyOnceWith(['line-2']);
    });

    test('disables controls while a mutation is pending', () => {
        render(<Harness active selectedIds={['line-1']} pending />);
        for (const control of screen.getAllByRole('checkbox')) expect(control).toBeDisabled();
        for (const name of ['Cancel', 'Remove selected']) expect(screen.getByRole('button', { name })).toBeDisabled();
    });

    test('hides bulk actions when the basket becomes empty', () => {
        const view = render(<Harness active selectedIds={['line-1']} />);
        view.rerender(<Harness items={[]} />);
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Remove selected' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Select items' })).toBeDisabled();
    });

    test('allows equal product names to be selected independently by line ID', async () => {
        const user = userEvent.setup();
        const onAction = vi.fn();
        render(<Harness active items={[items[0], { id: 'another-line', label: 'Apples' }]} onAction={onAction} />);
        await user.click(screen.getAllByRole('checkbox', { name: 'Select Apples' })[1]);
        await user.click(screen.getByRole('button', { name: 'Remove selected' }));
        expect(onAction).toHaveBeenCalledExactlyOnceWith(['another-line']);
    });

    test('exposes mixed and all selection states without changing the items reference', async () => {
        const user = userEvent.setup();
        render(<Harness active />);
        const all = screen.getByRole('checkbox', { name: 'Select all' });
        expect(all).toHaveAttribute('aria-checked', 'false');
        await user.click(screen.getByRole('checkbox', { name: 'Select Apples' }));
        expect(all).toHaveAttribute('aria-checked', 'mixed');
        await user.click(all);
        expect(all).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('checkbox', { name: 'Select Milk' })).toBeChecked();
        await user.click(all);
        expect(all).toHaveAttribute('aria-checked', 'false');
        expect(screen.getByRole('checkbox', { name: 'Select Apples' })).not.toBeChecked();
    });
});
