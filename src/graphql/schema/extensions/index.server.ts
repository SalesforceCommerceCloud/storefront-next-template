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
 * Every GraphQL extension of this project: the extensions of this folder plus any you add. An extension is `{ name, typeDefs,
 * resolvers? }` (see `SchemaExtension`); each one's SDL may use `extend type Query` / `Mutation` / `Product`. Remove an
 * entry to drop that part of the API; add one to extend it (see `README-GRAPHQL-CUSTOMIZATION.md`).
 *
 * The list is this module's default export.
 */
import type { SchemaExtension } from '@/graphql/schema/types';
import { cartExtension } from './cart.server';
import { catalogExtension } from './catalog.server';
import { checkoutExtension } from './checkout.server';
import { consentExtension } from './consent.server';
import { couponExtension } from './coupon.server';
import { customerExtension } from './customer.server';
import { sessionTokensExtension } from './session-tokens.server';

const extensions: readonly SchemaExtension[] = [
    catalogExtension,
    cartExtension,
    couponExtension,
    customerExtension,
    consentExtension,
    checkoutExtension,
    sessionTokensExtension,
];

export default extensions;
