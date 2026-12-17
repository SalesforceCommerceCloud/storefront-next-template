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
import { useMemo, type ReactNode } from 'react';
import CollapsibleSection from '@/components/collapsible-section';
import { groupBasketItemsByDepartment, type CartDepartmentGroup } from '@/lib/cart/group-by-department';
import type { ShopperProducts } from '@/scapi';

export interface CartDepartmentGroupsProps<T> {
    groups: readonly CartDepartmentGroup<T>[];
    renderItems: (items: T[], group: CartDepartmentGroup<T>) => ReactNode;
    defaultExpanded?: boolean;
    headingLevel?: 2 | 3;
}

/** Group loader-owned lines only when the source data or configured order changes. */
export function CartDepartmentItems<T extends { itemId?: string }>({
    items,
    productsByItemId,
    departmentOrder,
    otherLabel,
    ...props
}: Omit<CartDepartmentGroupsProps<T>, 'groups'> & {
    items: readonly T[];
    productsByItemId: Readonly<Record<string, ShopperProducts.schemas['Product'] | undefined>>;
    departmentOrder: readonly string[];
    otherLabel: string;
}) {
    const groups = useMemo(
        () => groupBasketItemsByDepartment(items, productsByItemId, { departmentOrder, otherLabel }),
        [items, productsByItemId, departmentOrder, otherLabel]
    );
    return <CartDepartmentGroups groups={groups} {...props} />;
}

/** Department disclosures retain row state while collapsed and start expanded. */
export default function CartDepartmentGroups<T>({
    groups,
    renderItems,
    defaultExpanded = true,
    headingLevel = 2,
}: CartDepartmentGroupsProps<T>) {
    const Heading = headingLevel === 3 ? 'h3' : 'h2';
    return (
        <div data-slot="cart-department-groups">
            {groups.map((group) => (
                <CollapsibleSection
                    key={group.isFallback ? 'fallback' : `catalog:${group.id}`}
                    defaultOpen={defaultExpanded}
                    summary={<Heading className="text-lg font-semibold">{group.label}</Heading>}>
                    {renderItems(group.items, group)}
                </CollapsibleSection>
            ))}
        </div>
    );
}
