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
import { getCartQuantityRules } from '@/lib/product/cart-quantity-policy';
import { isValidQuantity, type ProductQuantityRules } from '@/lib/product/quantity';

/** Replacement quantities follow the same merchant/native unit policy as ordinary cart edits. */
export function fitsReplacementQuantity(quantity: number, product?: ProductQuantityRules): boolean {
    if (
        [product?.minOrderQuantity, product?.stepQuantity].some(
            (value) => value !== undefined && (!Number.isFinite(value) || value <= 0)
        )
    )
        return false;
    return isValidQuantity(quantity, getCartQuantityRules(product));
}
