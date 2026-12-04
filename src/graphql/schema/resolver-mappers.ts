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
 * Which SCAPI types the resolver types use, for the `mappers` and `enumValues` of the resolver types: the type of
 * the response an object type's resolvers work on, and the internal values of the enums whose resolver map translates
 * GraphQL names to SCAPI values. The types are the `Scapi*` aliases of `types.ts`; `RESOLVER_TYPE_IMPORTS` says which
 * GraphQL type or enum uses which of them. The resolver types generator reads it (see `vite-plugins/graphql-operations.ts`).
 *
 * Why aliases: the generator accepts `module#Export` (and `module#Namespace#Export`, two levels) for `mappers` and
 * `enumValues`; both are documented forms. `ShopperSearch.schemas['ProductSearchHit']` is neither, and a type
 * exported under the name of the GraphQL type (`Basket`) would clash with the generated type of that name.
 *
 * Alternatives that avoid this file, tested with `@graphql-codegen/typescript-resolvers` 7.0.1 (all rely on behavior
 * the documentation does not describe, so a Codegen upgrade can change them; the compile checks in
 * `resolver-mappers.test.ts` and `pnpm typecheck` would then fail):
 *
 * - Namespace with an index access as the export: `'@/scapi#ShopperSearch.schemas[\'ProductSearchHit\']'`. The parser
 *   passes everything after `#` through, so this yields `import type { ShopperSearch } from '@/scapi'`.
 * - An inline type without `#`: `"import('@/scapi').ShopperSearch.schemas['ProductSearchHit']"`. A string without `#`
 *   is used verbatim as the type and imports nothing. The docs show only bare names and `Partial<{T}>` (the latter
 *   for `defaultMapper`), not `import()` types.
 * - A direct export under an alias: `'@/scapi#Basket as ScapiBasket'`. The `as` form is not in the docs.
 *
 * Gotchas for every alternative:
 *
 * - `enumValues` cannot take an index access: Codegen writes `import Name = <specifier>;`, which TypeScript rejects
 *   for `ShopperConsents.schemas['ChannelType']` (TS1005). Enums need a plain identifier, so an alias.
 * - A derived type in a `#` specifier breaks the import: `'@/scapi#NonNullable<Basket[\'productItems\']>[number]'`
 *   becomes `import type { NonNullable[number] } from '@/scapi'`, because the parser strips `<…>` from the import.
 *   Only the inline form (no `#`) can express it.
 * - An unused or misspelled `mappers` key only logs `Unused mappers: …`; a wrong `enumValues` key throws. The
 *   key checks in `resolver-mappers.test.ts` cover both.
 */
import type { TypeScriptResolversPluginConfig } from '@graphql-codegen/typescript-resolvers';
/**
 * What the resolver types file imports: the `contextType`, `mappers` and `enumValues` options of GraphQL Code Generator's
 * `typescript-resolvers` plugin, passed through unchanged. Each value is `module#Export`; module paths are written into the generated file
 * as given, so they use the `@/` alias.
 *
 * - `contextType`: the type of the request context.
 * - `mappers`: a GraphQL object type to the type its resolvers work on, for the types whose resolvers handle the SCAPI
 *   response instead of the GraphQL shape.
 * - `enumValues`: a GraphQL enum to the type of its internal values, for the enums whose resolver map translates the
 *   GraphQL names to SCAPI values (`{ EMAIL: 'email' }`).
 */
export const RESOLVER_TYPE_IMPORTS = {
    contextType: '@/graphql/context/types#GraphqlContext',
    mappers: {
        Basket: '@/graphql/schema/types#ScapiBasket',
        BasketItem: '@/graphql/schema/types#ScapiBasketItem',
        Customer: '@/graphql/schema/types#ScapiCustomer',
        CustomerAddress: '@/graphql/schema/types#ScapiCustomerAddress',
        CheckoutBasket: '@/graphql/schema/types#ScapiBasket',
        CheckoutOrder: '@/graphql/schema/types#ScapiOrder',
        CheckoutPaymentInstrument: '@/graphql/schema/types#ScapiPaymentInstrument',
        CheckoutShippingMethods: '@/graphql/schema/types#ScapiShippingMethodResult',
        Product: '@/graphql/schema/types#ScapiProduct',
        Variant: '@/graphql/schema/types#ScapiVariant',
        ImageGroup: '@/graphql/schema/types#ScapiImageGroup',
        Category: '@/graphql/schema/types#ScapiCategory',
        ProductHit: '@/graphql/schema/types#ScapiProductHit',
        ProductSearchResult: '@/graphql/schema/types#ScapiProductSearchResult',
        ProductSearchRefinement: '@/graphql/schema/types#ScapiProductSearchRefinement',
    },
    enumValues: {
        ConsentChannel: '@/graphql/schema/types#ScapiConsentChannel',
        ConsentStatus: '@/graphql/schema/types#ScapiConsentStatus',
    },
} satisfies Pick<TypeScriptResolversPluginConfig, 'contextType' | 'mappers' | 'enumValues'>;
