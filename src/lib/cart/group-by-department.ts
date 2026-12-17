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
import type { ShopperProducts } from '@/scapi';

export interface CartDepartmentGroup<T> {
    id: string;
    label: string;
    items: T[];
    isFallback?: true;
}

type DepartmentProduct = Pick<ShopperProducts.schemas['Product'], 'primaryCategoryId' | 'primaryCategory'>;

export interface DepartmentGroupingOptions {
    departmentOrder: readonly string[];
    otherLabel: string;
}

/**
 * Group native basket lines by their primary category's department ancestor.
 * Product enrichment is keyed by basket item ID, matching the cart loader.
 * Unresolved or unmapped categories share a translated fallback, placed last.
 * Input line order and native amounts are preserved inside every department.
 */
export function groupBasketItemsByDepartment<T extends { itemId?: string }>(
    items: readonly T[],
    productsByItemId: Readonly<Record<string, DepartmentProduct | undefined>>,
    { departmentOrder, otherLabel }: DepartmentGroupingOptions
): CartDepartmentGroup<T>[] {
    const departmentIds = new Set(departmentOrder);
    const groups = new Map<string, CartDepartmentGroup<T>>();
    const otherItems: T[] = [];

    for (const item of items) {
        const product = item.itemId ? productsByItemId[item.itemId] : undefined;
        const primaryCategory = product?.primaryCategory;
        const department = primaryCategory?.parentCategoryTree?.find(
            (category) => category.id && category.name && departmentIds.has(category.id)
        );
        const category =
            department ?? (primaryCategory?.id && departmentIds.has(primaryCategory.id) ? primaryCategory : undefined);

        if (!category?.id || !category.name) {
            otherItems.push(item);
            continue;
        }
        const group = groups.get(category.id);
        if (group) group.items.push(item);
        else groups.set(category.id, { id: category.id, label: category.name, items: [item] });
    }

    const ordered = [...departmentIds].flatMap((id) => {
        const group = groups.get(id);
        return group ? [group] : [];
    });
    if (otherItems.length) ordered.push({ id: '__other__', label: otherLabel, items: otherItems, isFallback: true });
    return ordered;
}
