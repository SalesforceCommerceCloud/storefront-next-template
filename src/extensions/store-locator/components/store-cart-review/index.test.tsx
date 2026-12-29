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
import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '@/extensions/store-locator/locales/en-GB/translations.json';
import fr from '@/extensions/store-locator/locales/fr-FR/translations.json';
import Review, { type StoreCartReviewProps } from './index';
import { reviewFixture } from './review.fixture';
afterEach(cleanup);
const actions = () => ({
    onRetry: vi.fn(),
    onRemove: vi.fn(),
    onChangeQuantity: vi.fn(),
});
async function draw(props: Partial<StoreCartReviewProps> = {}, locale = 'en-GB') {
    const i18n = createInstance();
    await i18n.init({
        lng: locale,
        fallbackLng: 'en-GB',
        resources: { 'en-GB': { extStoreLocator: en }, 'fr-FR': { extStoreLocator: fr } },
        interpolation: { escapeValue: false },
    });
    const callbacks = actions();
    const assessment = reviewFixture();
    const all = { storeName: 'Store B', assessment, ...callbacks, ...props };
    const view = render(
        <I18nextProvider i18n={i18n}>
            <Review {...all} />
        </I18nextProvider>
    );
    return { ...view, callbacks, all };
}
it.each([
    ['en-GB', 30, 'Checkout is unavailable'],
    ['fr-FR', 80, 'Le paiement est indisponible'],
])('renders %s cart resolution for %s lines', async (locale, count, checkoutMessage) => {
    const assessment = reviewFixture(Number(count));
    await draw({ assessment }, String(locale));
    expect(screen.getByRole('alert')).toHaveTextContent(String(checkoutMessage));
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(Number(count));
});
it('keeps actions disabled during confirmed mutation', async () => {
    const assessment = reviewFixture();
    await draw({ assessment, mutationPending: true });
    expect(screen.getAllByRole('button').every((button) => button.hasAttribute('disabled'))).toBe(true);
});
it.each([
    'unverified',
    'stale',
] as const)('exposes accessible %s and retry without treating errors as sold out', async (error) => {
    const { callbacks } = await draw({ error });
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(callbacks.onRetry).toHaveBeenCalledOnce();
});
it('reports inventory readiness without granting checkout authorization', async () => {
    const assessment = reviewFixture(0);
    assessment.inventoryReady = true;
    assessment.status = 'ready';
    await draw({ assessment });
    expect(screen.getByRole('status')).toHaveTextContent('current stock checks passed');
    expect(screen.queryByRole('button', { name: /checkout/i })).not.toBeInTheDocument();
});

it.each([
    'unavailable',
    'needs-inventory-update',
] as const)('retains a whole recipe with %s ingredients and offers only removal', async (status) => {
    const assessment = reviewFixture(1);
    assessment.lines[0].status = status;
    assessment.lines[0].components = [
        {
            productId: 'ingredient',
            name: 'Ingredient',
            quantity: 2,
            skuQuantity: 2,
            inventoryMatches: false,
            status,
            options: [],
        },
    ];
    const { callbacks } = await draw({ assessment });
    expect(screen.getByText(/Your recipe stays together/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Find a replacement/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Keep/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Product 1' }));
    expect(callbacks.onRemove).toHaveBeenCalledWith('line-0');
});

it('does not offer inert replacement buttons without a mutation consumer', async () => {
    const assessment = reviewFixture();
    await draw({
        assessment,
        renderSubstitutionTrigger: () => <button>Shared cart picker</button>,
    });
    expect(screen.queryByRole('button', { name: /Choose replacement:/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Shared cart picker' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Find replacements for/ })).not.toBeInTheDocument();
});
