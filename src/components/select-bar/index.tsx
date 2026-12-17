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
import { useCallback, useId, useMemo, type ReactNode, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

export interface SelectBarItem {
    id: string;
    label: string;
}

export interface SelectBarProps {
    /** All selectable rows, including collapsed groups. IDs must be unique. */
    items: readonly SelectBarItem[];
    active: boolean;
    selectedIds: readonly string[];
    pending?: boolean;
    labels: {
        select: string;
        cancel: string;
        selectAll: string;
        action: string;
        selectedCount: (count: number) => string;
        selectItem: (label: string) => string;
    };
    onActiveChange: (active: boolean) => void;
    onSelectionChange: (ids: string[]) => void;
    onAction: (ids: string[]) => void;
    actionRef?: Ref<HTMLButtonElement>;
    /** Optional heading layout supplied by the owning page. */
    renderHeader?: (trigger: ReactNode) => ReactNode;
    triggerVariant?: 'outline' | 'secondary';
    triggerClassName?: string;
    triggerIcon?: ReactNode;
    /** The page can place the action bar within its own scroll column. */
    actionsInChildren?: boolean;
    /** Place the checkbox beside row controls; do not wrap the row in a label. */
    children: (renderCheckbox: (itemId: string) => ReactNode, actions: ReactNode) => ReactNode;
}

/**
 * Controlled selection UI. The owner clears mode and selection on navigation,
 * empty lists and successful removal. A failed removal retains both.
 */
export default function SelectBar({
    items,
    active,
    selectedIds,
    pending = false,
    labels,
    onActiveChange,
    onSelectionChange,
    onAction,
    actionRef,
    renderHeader,
    triggerVariant = 'outline',
    triggerClassName,
    triggerIcon,
    actionsInChildren = false,
    children,
}: SelectBarProps) {
    const listId = useId();
    const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
    const currentIds = useMemo(
        () => items.filter((item) => selected.has(item.id)).map((item) => item.id),
        [items, selected]
    );
    const selecting = active && items.length > 0;
    const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
    const allSelected = currentIds.length === items.length;
    const { selectItem } = labels;

    const renderCheckbox = useCallback(
        (itemId: string): ReactNode => {
            const item = itemsById.get(itemId);
            if (!selecting || !item) return null;
            return (
                <Checkbox
                    aria-label={selectItem(item.label)}
                    checked={selected.has(itemId)}
                    disabled={pending}
                    onCheckedChange={(checked) => {
                        onSelectionChange(
                            checked === true
                                ? [...new Set([...currentIds, itemId])]
                                : currentIds.filter((id) => id !== itemId)
                        );
                    }}
                />
            );
        },
        [currentIds, itemsById, onSelectionChange, pending, selectItem, selected, selecting]
    );

    const trigger = (
        <Button
            type="button"
            variant={triggerVariant}
            className={triggerClassName}
            disabled={pending || items.length === 0}
            onClick={() => {
                onSelectionChange([]);
                onActiveChange(!selecting);
            }}>
            {!selecting && triggerIcon}
            {selecting ? labels.cancel : labels.select}
        </Button>
    );

    const actions = selecting ? (
        <div
            data-slot="select-bar-actions"
            className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-border bg-background p-4"
            aria-busy={pending}>
            <span role="status">{labels.selectedCount(currentIds.length)}</span>
            <div className="flex items-center gap-2">
                <Checkbox
                    id={`${listId}-all`}
                    checked={allSelected ? true : currentIds.length > 0 ? 'indeterminate' : false}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                        onSelectionChange(checked === true ? items.map((item) => item.id) : [])
                    }
                />
                <label htmlFor={`${listId}-all`}>{labels.selectAll}</label>
            </div>
            <Button
                ref={actionRef}
                type="button"
                disabled={pending || currentIds.length === 0}
                onClick={() => onAction(currentIds)}>
                {labels.action}
            </Button>
        </div>
    ) : null;

    return (
        <div data-slot="select-bar">
            {renderHeader ? renderHeader(trigger) : trigger}
            <div id={listId}>{children(renderCheckbox, actionsInChildren ? actions : null)}</div>
            {!actionsInChildren && actions}
        </div>
    );
}
