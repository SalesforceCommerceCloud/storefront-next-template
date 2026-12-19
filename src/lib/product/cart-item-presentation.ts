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
import type { i18n as I18n } from 'i18next';

/** Vertical-overridable cart text; canonical quantities and wording retain their existing presentation. */
export function formatCartItemQuantity(
    quantity: number,
    _unit: string | undefined,
    _locale: string,
    _instance?: I18n
): number | string {
    return quantity;
}

export function cartItemRateSuffix(_unit: string | undefined, _locale?: string, _instance?: I18n): string {
    return 'each';
}

export function showCartItemRate(quantity: number, _unit: string | undefined): boolean {
    return quantity > 1;
}

export function countCartItems(items?: readonly { quantity?: number }[] | null): number {
    return items?.reduce((count, item) => count + (item.quantity ?? 1), 0) ?? 0;
}
