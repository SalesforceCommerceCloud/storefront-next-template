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
import { cloneElement, Component, createRef, useId, useMemo, type ReactElement, type ReactNode } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { groupBasketItemsByDepartment, type CartDepartmentGroup } from '@/lib/cart/group-by-department';
import type { ShopperProducts } from '@/scapi';
import { cn } from '@/lib/utils';

type Item = { itemId?: string };
export type StableRowSection<T extends Item> = {
    /** Stable, caller-owned identity for a logical section. */
    id: string;
    items: readonly T[];
    header?: ReactNode;
    /** Optional text announced as the section context of each row. */
    description?: string;
    headingLevel?: 2 | 3;
    /** Sections such as unavailable items can present their rows without aisle subheadings. */
    groupByDepartment?: boolean;
    rowClassName?: string;
    lastRowClassName?: string;
};
type Props<T extends Item> = {
    items: readonly T[];
    rows: readonly ReactElement[];
    productsByItemId: Readonly<Record<string, ShopperProducts.schemas['Product'] | undefined>>;
    departmentOrder: readonly string[];
    otherLabel: string;
    headingLevel: 2 | 3;
    className?: string;
    /** Ordered, disjoint sections that together contain each original item object exactly once. */
    sections?: readonly StableRowSection<T>[];
};

type ListProps<T extends Item> = Props<T> & { listId: string; groups: readonly CartDepartmentGroup<T>[] };
type State = { collapsed: ReadonlySet<string> };
type FocusSnapshot = {
    element: HTMLElement;
    wasHeading: boolean;
    start: number | null;
    end: number | null;
    direction: 'forward' | 'backward' | 'none' | null;
} | null;

/** A single keyed list keeps row components mounted when catalog data changes their grouping. */
class StableRows<T extends Item> extends Component<ListProps<T>, State, FocusSnapshot> {
    state: State = { collapsed: new Set() };
    private readonly list = createRef<HTMLUListElement>();

    getSnapshotBeforeUpdate(): FocusSnapshot {
        const element = document.activeElement;
        if (!(element instanceof HTMLElement) || !this.list.current?.contains(element)) return null;
        const input = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
        return {
            element,
            wasHeading: Boolean(element.closest('[data-department-heading]')),
            start: input?.selectionStart ?? null,
            end: input?.selectionEnd ?? null,
            direction: input?.selectionDirection ?? null,
        };
    }

    componentDidUpdate(_prevProps: ListProps<T>, _prevState: State, snapshot: FocusSnapshot) {
        if (!snapshot) return;
        if (!snapshot.element.isConnected) {
            if (snapshot.wasHeading && document.activeElement === document.body) {
                const target =
                    this.list.current?.querySelector<HTMLElement>('[data-cart-row]:not([hidden])') ??
                    this.list.current?.querySelector<HTMLElement>('[data-department-heading] button') ??
                    this.list.current;
                target?.focus({ preventScroll: true });
            }
            return;
        }
        const row = snapshot.element.closest<HTMLElement>('[data-department-id]');
        const groupId = row?.dataset.departmentId;
        if (
            groupId &&
            this.state.collapsed.has(groupId) &&
            (document.activeElement === document.body || document.activeElement === snapshot.element)
        ) {
            this.setState(
                ({ collapsed }) => {
                    const next = new Set(collapsed);
                    next.delete(groupId);
                    return { collapsed: next };
                },
                () => this.restoreFocus(snapshot)
            );
        } else if (document.activeElement === document.body) {
            this.restoreFocus(snapshot);
        }
    }

    private restoreFocus(snapshot: NonNullable<FocusSnapshot>) {
        if (!snapshot.element.isConnected || document.activeElement !== document.body) return;
        snapshot.element.focus({ preventScroll: true });
        if (
            (snapshot.element instanceof HTMLInputElement || snapshot.element instanceof HTMLTextAreaElement) &&
            snapshot.start !== null &&
            snapshot.end !== null
        ) {
            snapshot.element.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction ?? undefined);
        }
    }

    render() {
        const { items, rows, groups, headingLevel, className, listId, sections } = this.props;
        const itemIndex = new Map(items.map((item, index) => [item, index]));
        const rowId = (index: number) => `${listId}-row-${encodeURIComponent(items[index].itemId ?? String(index))}`;
        const groupId = (id: string) => `${listId}-group-${encodeURIComponent(id)}`;
        const itemRow = (
            index: number,
            departmentId?: string,
            sectionDescriptionId?: string,
            section?: StableRowSection<T>,
            isLast = false
        ) =>
            cloneElement(rows[index], {
                key: `row-${items[index].itemId ?? index}`,
                id: rowId(index),
                tabIndex: -1,
                'data-cart-row': '',
                className: cn(
                    (rows[index].props as { className?: string }).className,
                    section?.rowClassName,
                    isLast && section?.lastRowClassName
                ),
                hidden: departmentId !== undefined && this.state.collapsed.has(departmentId),
                'data-department-id': departmentId,
                'aria-describedby':
                    [sectionDescriptionId, departmentId !== undefined ? groupId(departmentId) : undefined]
                        .filter(Boolean)
                        .join(' ') || undefined,
            } as Record<string, unknown>);
        const renderSection = (section?: StableRowSection<T>) => {
            const sectionItems = section?.items ?? items;
            const indexes = sectionItems
                .map((item) => itemIndex.get(item))
                .filter((index): index is number => index !== undefined);
            if (indexes.length === 0) return [];
            const indexSet = new Set(indexes);
            const descriptionId = section?.description
                ? `${listId}-section-${encodeURIComponent(section.id)}`
                : undefined;
            const header = section
                ? [
                      <li key={`section-${section.id}`} data-department-heading>
                          {section.header}
                          {descriptionId && (
                              <span id={descriptionId} className="sr-only">
                                  {section.description}
                              </span>
                          )}
                      </li>,
                  ]
                : [];
            const Heading = (section?.headingLevel ?? headingLevel) === 3 ? 'h3' : 'h2';
            const sectionGroups = groups
                .map((group) => ({
                    group,
                    count: group.items.filter((item) => {
                        const index = itemIndex.get(item);
                        return index !== undefined && indexSet.has(index);
                    }).length,
                    identity: JSON.stringify([
                        section?.id ?? null,
                        group.isFallback ? 'fallback' : `catalog:${group.id}`,
                    ]),
                }))
                .filter(({ count }) => count > 0);
            const navigation =
                section?.groupByDepartment !== false && sectionGroups.length > 1
                    ? [
                          <li key={`navigation-${section?.id ?? 'default'}`} data-slot="cart-department-navigation">
                              <div className="flex flex-wrap gap-2 pb-2">
                                  {sectionGroups.map(({ group, count, identity }) => (
                                      <a
                                          key={identity}
                                          href={`#${encodeURIComponent(groupId(identity))}`}
                                          className="inline-flex items-center gap-1 rounded-full bg-muted px-4 py-2 text-sm font-semibold hover:bg-muted-hover focus-visible:outline-2 focus-visible:outline-offset-2">
                                          {group.label} <span className="text-muted-foreground">{count}</span>
                                      </a>
                                  ))}
                              </div>
                          </li>,
                      ]
                    : [];
            const groupedRows =
                groups.length && section?.groupByDepartment !== false
                    ? groups.flatMap((group) => {
                          const groupIndexes = group.items
                              .map((item) => itemIndex.get(item))
                              .filter((index): index is number => index !== undefined && indexSet.has(index));
                          if (!groupIndexes.length) return [];
                          // Namespace fallback and category identity by section to keep disclosures independent.
                          const identity = JSON.stringify([
                              section?.id ?? null,
                              group.isFallback ? 'fallback' : `catalog:${group.id}`,
                          ]);
                          const collapsed = this.state.collapsed.has(identity);
                          return [
                              <li key={`group-${identity}`} data-department-heading>
                                  <Heading id={groupId(identity)} className="scroll-mt-40 text-lg font-semibold">
                                      <button
                                          type="button"
                                          aria-expanded={!collapsed}
                                          aria-controls={groupIndexes.map(rowId).join(' ')}
                                          className="flex w-full items-center justify-between gap-4 py-4 text-left"
                                          onClick={() =>
                                              this.setState(({ collapsed: current }) => {
                                                  const next = new Set(current);
                                                  if (next.has(identity)) next.delete(identity);
                                                  else next.add(identity);
                                                  return { collapsed: next };
                                              })
                                          }>
                                          {group.label}
                                          <ChevronDownIcon aria-hidden="true" className="size-5" />
                                      </button>
                                  </Heading>
                              </li>,
                              ...groupIndexes.map((index) => itemRow(index, identity, descriptionId, section)),
                          ];
                      })
                    : indexes.map((index, position) =>
                          itemRow(index, undefined, descriptionId, section, position === indexes.length - 1)
                      );
            return [...header, ...navigation, ...groupedRows];
        };
        return (
            <ul
                ref={this.list}
                tabIndex={-1}
                role="list"
                className={className}
                data-slot={groups.length ? 'cart-department-groups' : undefined}>
                {sections ? sections.flatMap(renderSection) : renderSection()}
            </ul>
        );
    }
}

export default function StableDepartmentRows<T extends Item>(props: Props<T>) {
    const listId = useId();
    const { items, productsByItemId, departmentOrder, otherLabel } = props;
    const groups = useMemo(
        () =>
            departmentOrder.length
                ? groupBasketItemsByDepartment(items, productsByItemId, { departmentOrder, otherLabel })
                : [],
        [items, productsByItemId, departmentOrder, otherLabel]
    );
    return <StableRows {...props} listId={listId} groups={groups} />;
}
