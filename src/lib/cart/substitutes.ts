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
import type { ShopperBasketsV2, ShopperProducts } from '@/scapi';
export type CartSubstitutionButtonProps = {
    basket: ShopperBasketsV2.schemas['Basket'];
    product: ShopperBasketsV2.schemas['ProductItem'] & Partial<ShopperProducts.schemas['Product']>;
};

/** Read-only catalog choices. Selecting one is presentation intent, never a basket mutation plan. */
export type CartSubstituteChoices = {
    basketId: string;
    basketLastModified: string;
    itemId: string;
    productId: string;
    quantity: number;
    categoryId: string;
    storeId?: string;
    storeName?: string;
    currency: string;
    products: { productId: string; name: string; unitPrice: number; image?: string }[];
};
export type CartSubstituteResponse =
    | { success: true; choices: CartSubstituteChoices }
    | { success: false; code: string };
