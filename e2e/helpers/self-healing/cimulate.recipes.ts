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

export const cimulateRecipes: HealingRecipe[] = [
    {
        name: 'nativeLauncher',
        description: 'Native shopper assistant launcher on pages without the storefront header',
        selectors: ['.cim-widget-minimized-button', 'button[aria-label="Open chat"]'],
        context: 'Commerce Client launcher rendered before conversation initialization on minimal auth pages',
    },
    {
        name: 'openChatButton',
        description: 'Storefront header shopper assistant button',
        selectors: [
            '[data-testid="header-chat-pill"]',
            'header button[aria-label*="assistant" i]',
            'header button[aria-label*="chat" i]',
        ],
        context: 'Header button that loads and opens the shopper assistant',
    },
    {
        name: 'currencySelector',
        description: 'Storefront currency selector',
        selectors: ['select[aria-label^="Currency"]', 'footer select[aria-label*="currency" i]'],
        context: 'Footer native selector that updates currency without a full page load',
    },
    {
        name: 'localeSelector',
        description: 'Storefront language selector',
        selectors: ['select[aria-label^="Language"]', 'footer select[aria-label*="language" i]'],
        context:
            'Footer native selector that commits another supported locale and reloads the document after navigation',
    },
];
