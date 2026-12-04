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
/**
 * The types the schema is built from: the extension shape, and the SCAPI types that have no export of their own, for
 * the `mappers` and `enumValues` of the resolver types (see `resolver-mappers.ts` for why they are aliases).
 */
import type { SchemaExtension as CoreSchemaExtension } from '@salesforce/storefront-next-runtime/graphql';
import type {
    Basket,
    ShopperBasketsV2,
    ShopperConsents,
    ShopperCustomers,
    ShopperOrders,
    ShopperProducts,
    ShopperSearch,
} from '@/scapi';
import type { GraphqlContext } from '@/graphql/context/types';

/** An SDL fragment (may use `extend type`) and the resolvers for it. */
export type SchemaExtension = CoreSchemaExtension<GraphqlContext>;

export type ScapiBasket = Basket;
export type ScapiBasketItem = NonNullable<Basket['productItems']>[number];

export type ScapiConsentChannel = ShopperConsents.schemas['ChannelType'];
export type ScapiConsentStatus = ShopperConsents.schemas['ConsentStatus'];

export type ScapiCustomer = ShopperCustomers.schemas['Customer'];
export type ScapiCustomerAddress = ShopperCustomers.schemas['CustomerAddress'];
export type ScapiOrder = ShopperOrders.schemas['Order'];
export type ScapiPaymentInstrument = ShopperBasketsV2.schemas['OrderPaymentInstrument'];
export type ScapiShippingMethodResult = ShopperBasketsV2.schemas['ShippingMethodResult'];
export type ScapiProduct = ShopperProducts.schemas['Product'];
export type ScapiVariant = ShopperProducts.schemas['Variant'];
export type ScapiImageGroup = ShopperProducts.schemas['ImageGroup'];
export type ScapiCategory = ShopperProducts.schemas['Category'];
export type ScapiProductHit = ShopperSearch.schemas['ProductSearchHit'];
export type ScapiProductSearchResult = ShopperSearch.schemas['ProductSearchResult'];
export type ScapiProductSearchRefinement = ShopperSearch.schemas['ProductSearchRefinement'];
