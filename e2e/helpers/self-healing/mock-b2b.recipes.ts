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
import type { HealingRecipe } from './types';

/** Locator documentation only: the mock payment profile disables action healing. */
export const mockB2BRecipes: HealingRecipe[] = [
    {
        name: 'nativeContact',
        description: 'Native guest contact form',
        selectors: ['input[name="firstName"]', 'input[autocomplete="given-name"]'],
        context: 'Contact information section of native checkout',
    },
    {
        name: 'nativeAddress',
        description: 'Native delivery street',
        selectors: ['input[name="street"]', 'input[autocomplete="street-address"]'],
        context: 'Delivery address section of native checkout',
    },
    {
        name: 'nativeSave',
        description: 'Section save control',
        selectors: ['button[type="submit"]'],
        context: 'Scope to the contact, address or delivery form by its visible heading',
    },
    {
        name: 'nativePay',
        description: 'Explicit payment submission',
        selectors: ['button:has-text("Pay and place order")'],
        context: 'Native Payment card; never retry or heal this action automatically',
    },
    {
        name: 'nativePaymentStatus',
        description: 'Explicit payment recovery',
        selectors: ['button:has-text("Check payment status")'],
        context: 'Native Payment card; distinct from checkout status refresh',
    },
];
