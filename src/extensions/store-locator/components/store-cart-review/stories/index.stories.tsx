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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, expect, within, userEvent } from 'storybook/test';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '@/extensions/store-locator/locales/en-GB/translations.json';
import fr from '@/extensions/store-locator/locales/fr-FR/translations.json';
import Review from '../index';
import { reviewFixture, recipeReviewFixture } from '../review.fixture';
const meta = {
    title: 'Extensions/Store Locator/Store Cart Review',
    component: Review,
    tags: ['store-switch-regression', 'interaction', 'story7-cart-review'],
    args: {
        storeName: 'Store B',
        onRetry: fn(),
        onRemove: fn(),
        onChangeQuantity: fn(),
    },
    decorators: [
        (Story, context) => {
            const locale = String(context.parameters.reviewLocale ?? 'en-GB');
            const i18n = createInstance();
            void i18n.init({
                lng: locale,
                fallbackLng: 'en-GB',
                initImmediate: false,
                resources: { 'en-GB': { extStoreLocator: en }, 'fr-FR': { extStoreLocator: fr } },
            });
            return (
                <I18nextProvider i18n={i18n}>
                    <div className="p-4 max-w-3xl">
                        <Story />
                    </div>
                </I18nextProvider>
            );
        },
    ],
    parameters: {
        docs: {
            description: {
                component:
                    'Explicit presentation doubles. Confirmed mutations and the server checkout guard are supplied by the parent integration; these stories do not establish native acceptance.',
            },
        },
    },
} satisfies Meta<typeof Review>;
export default meta;
type Story = StoryObj<typeof meta>;
export const UKThirtyLines: Story = {
    args: { assessment: reviewFixture(30) },
    play: async ({ canvasElement }) => {
        const page = within(canvasElement);
        await expect(page.getAllByRole('heading', { level: 3 })).toHaveLength(30);
    },
};
export const FrenchEightyLines: Story = {
    parameters: { reviewLocale: 'fr-FR' },
    args: { assessment: reviewFixture(80) },
    play: async ({ canvasElement }) => {
        const page = within(canvasElement);
        await expect(page.getAllByRole('heading', { level: 3 })).toHaveLength(80);
        await expect(page.getByRole('alert')).toHaveTextContent('Le paiement est indisponible');
    },
};
export const Loading: Story = { args: { loading: true } };
export const Unverified: Story = { args: { error: 'unverified' } };
export const Stale: Story = { args: { error: 'stale' } };
export const MutationPending: Story = {
    args: { assessment: reviewFixture(), mutationPending: true },
    play: async ({ canvasElement }) => {
        await expect(
            within(canvasElement)
                .getAllByRole('button')
                .every((button) => button.hasAttribute('disabled'))
        ).toBe(true);
    },
};

export const RecipeRetained: Story = {
    args: { assessment: recipeReviewFixture() },
    play: async ({ canvasElement, args }) => {
        const page = within(canvasElement);
        await expect(page.getByText(/Your recipe stays together/)).toBeVisible();
        await expect(page.queryByRole('button', { name: /Find a replacement/ })).not.toBeInTheDocument();
        await userEvent.click(page.getByRole('button', { name: 'Remove Avocado toast' }));
        await expect(args.onRemove).toHaveBeenCalledWith('line-0');
    },
};
export const FrenchRecipe: Story = {
    args: { assessment: recipeReviewFixture() },
    parameters: { reviewLocale: 'fr-FR' },
    play: async ({ canvasElement, args }) => {
        const page = within(canvasElement);
        await expect(page.getByText(/Votre recette reste groupée/)).toBeVisible();
        await expect(page.queryByRole('button', { name: /Trouver un remplacement/ })).not.toBeInTheDocument();
        await userEvent.click(page.getByRole('button', { name: 'Retirer Avocado toast' }));
        await expect(args.onRemove).toHaveBeenCalledWith('line-0');
    },
};
