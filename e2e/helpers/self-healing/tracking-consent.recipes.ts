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

export const consentDialogRecipe: HealingRecipe = {
    name: 'banner',
    description: 'The global tracking-consent dialog',
    selectors: [
        '[role="dialog"][aria-labelledby="tracking-consent-banner-title"]',
        '[role="dialog"]:has-text("Tracking Consent")',
    ],
    context: 'Client-rendered consent banner before a preference is saved',
    fallbackStrategy: 'Find the consent dialog containing Accept and Decline buttons',
};
export const consentAcceptRecipe: HealingRecipe = {
    name: 'accept',
    description: 'Accept tracking in the consent dialog',
    selectors: [
        '[aria-labelledby="tracking-consent-banner-title"] button:has-text("Accept")',
        '[role="dialog"] button:has-text("Accept")',
    ],
    context: 'Accept action in the tracking consent banner',
    fallbackStrategy: 'Use the accessible Accept button inside the consent dialog',
};
export const consentDeclineRecipe: HealingRecipe = {
    name: 'decline',
    description: 'Decline tracking in the consent dialog',
    selectors: [
        '[aria-labelledby="tracking-consent-banner-title"] button:has-text("Decline")',
        '[role="dialog"] button:has-text("Decline")',
    ],
    context: 'Decline action in the tracking consent banner',
    fallbackStrategy: 'Use the accessible Decline button inside the consent dialog',
};
export const consentHomeRecipe: HealingRecipe = {
    name: 'home',
    description: 'Visible storefront header home link',
    selectors: ['[data-testid="header-logo"]:visible', 'header a:has(img[alt="Home"])'],
    context: 'Header home link used for SPA navigation without reloading the document',
    fallbackStrategy: 'Find the visible header logo link to the site homepage',
};
export const trackingConsentRecipes = [
    consentDialogRecipe,
    consentAcceptRecipe,
    consentDeclineRecipe,
    consentHomeRecipe,
];
