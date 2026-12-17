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
import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CartDepartmentGroups from './index';
import SelectBar from '@/components/select-bar';

const groups = [
    { id: 'produce', label: 'Produce', items: [{ id: 'apple', label: 'Apples' }] },
    { id: 'dairy', label: 'Dairy and eggs', items: [{ id: 'milk', label: 'Milk' }] },
];
const labels = {
    select: 'Select items',
    cancel: 'Cancel',
    selectAll: 'Select all',
    action: 'Remove selected',
    selectedCount: (count: number) => `${count} selected`,
    selectItem: (label: string) => `Select ${label}`,
};

function getSummary(name: string) {
    const summary = screen.getByRole('heading', { name }).closest('summary');
    if (!summary) throw new Error('Department heading must have a disclosure');
    return summary;
}

function GroupedSelection({ onAction }: { onAction: (ids: string[]) => void }) {
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    return (
        <SelectBar
            items={groups.flatMap((group) => group.items)}
            active
            selectedIds={selectedIds}
            labels={labels}
            onActiveChange={() => {}}
            onSelectionChange={setSelectedIds}
            onAction={onAction}>
            {(checkbox) => (
                <CartDepartmentGroups
                    groups={groups}
                    renderItems={(items) =>
                        items.map((item) => (
                            <div key={item.id}>
                                {checkbox(item.id)}
                                <span>{item.label}</span>
                            </div>
                        ))
                    }
                />
            )}
        </SelectBar>
    );
}

describe('CartDepartmentGroups', () => {
    test('starts every group expanded and toggles native disclosure controls', async () => {
        const user = userEvent.setup();
        const view = render(<GroupedSelection onAction={() => {}} />);
        const details = view.container.querySelectorAll('details');
        expect(details).toHaveLength(2);
        for (const detail of details) expect(detail).toHaveAttribute('open');
        const summary = getSummary('Produce');
        await user.click(summary);
        expect(details[0]).not.toHaveAttribute('open');
        await user.click(summary);
        expect(details[0]).toHaveAttribute('open');
    });

    test('selects collapsed rows, preserves their checked state and submits each line once', async () => {
        const user = userEvent.setup();
        const onAction = vi.fn();
        render(<GroupedSelection onAction={onAction} />);
        const summary = getSummary('Produce');
        await user.click(summary);
        await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
        expect(screen.getByRole('status')).toHaveTextContent('2 selected');
        await user.click(summary);
        expect(screen.getByRole('checkbox', { name: 'Select Apples' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Remove selected' }));
        expect(onAction).toHaveBeenCalledExactlyOnceWith(['apple', 'milk']);
    });

    test('renders no disclosures for an empty cart', () => {
        const { container } = render(<CartDepartmentGroups groups={[]} renderItems={() => null} />);
        expect(container.querySelector('details')).toBeNull();
    });

    test('uses level-three headings when nested under fulfillment sections', () => {
        render(<CartDepartmentGroups groups={groups} headingLevel={3} renderItems={() => null} />);
        expect(screen.getByRole('heading', { level: 3, name: 'Produce' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    });
});
