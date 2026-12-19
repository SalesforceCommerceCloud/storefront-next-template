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
import { useState, useEffect } from 'react';
import { createMemoryRouter, RouterProvider, useInRouterContext } from 'react-router';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { createInstance } from 'i18next';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { StoreChangeAnnouncement } from '@/extensions/store-locator/providers/selection';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
import { createSelectionCoordinator } from '@/extensions/store-locator/stores/selection-coordinator';
import { completedChangeFixture } from '@/extensions/store-locator/tests/fixtures/completed-store-change';
import BasketProvider, { useBasket } from '@/providers/basket';
import enGB from '@/extensions/store-locator/locales/en-GB/translations.json';
import frFR from '@/extensions/store-locator/locales/fr-FR/translations.json';

function ShoppingSummary({ locale, complete }: { locale: string; complete: () => void }) {
    const selected = useStoreLocator((state) => state.selectedStoreInfo);
    const basket = useBasket();
    const review = useStoreLocator((state) => state.completedChange?.result.cartAssessment);
    const { t } = useTranslation('extStoreLocator');
    return (
        <section className="mx-auto w-full max-w-sm space-y-4 border p-6" aria-label="Shopping summary">
            <p>{selected?.name}</p>
            <p data-testid="total">
                {basket
                    ? new Intl.NumberFormat(locale, {
                          style: 'currency',
                          currency: locale === 'fr-FR' ? 'EUR' : 'GBP',
                      }).format(basket.orderTotal ?? 0)
                    : '…'}
            </p>
            {review && !review.inventoryReady && <p role="note">{t('storeLocator.cartReview.provisional')}</p>}
            <Button onClick={complete}>Complete change</Button>
            <StoreChangeAnnouncement />
        </section>
    );
}

/** Fixtures attest calculation for consumer testing only; no native operation runs in Storybook. */
function PublicationFixture({
    locale = 'en-GB',
    completed = false,
    unresolved = false,
}: {
    locale?: string;
    completed?: boolean;
    unresolved?: boolean;
}) {
    const [fixture] = useState(() => {
        const store = createStoreLocatorStore({ selectedStoreInfo: { id: 'A', name: 'Store A', inventoryId: 'IA' } });
        const coordinator = createSelectionCoordinator(store);
        const complete = () => {
            const operation = coordinator.begin('B', store.getState().generation);
            if (operation) {
                const result = completedChangeFixture();
                const assessment = result.storeChange.cartAssessment;
                const item = result.storeChange.basket.productItems?.[0];
                if (unresolved && assessment && item) {
                    assessment.inventoryReady = false;
                    assessment.status = 'needs-attention';
                    assessment.lines[0].status = 'unavailable';
                    assessment.lines[0].inventoryMatches = false;
                    item.inventoryId = 'IA';
                }
                coordinator.complete(operation.id, result);
            }
        };
        if (completed) complete();
        const i18n = createInstance();
        void i18n.init({
            lng: locale,
            fallbackLng: 'en-GB',
            initAsync: false,
            resources: { 'en-GB': { extStoreLocator: enGB }, 'fr-FR': { extStoreLocator: frFR } },
        });
        return { store, complete, i18n };
    });
    return (
        <I18nextProvider i18n={fixture.i18n}>
            <StoreLocatorContext.Provider value={fixture.store}>
                <BasketProvider basket={{ basketId: 'completed-cart', orderTotal: 10 }}>
                    <ShoppingSummary locale={locale} complete={fixture.complete} />
                </BasketProvider>
            </StoreLocatorContext.Provider>
        </I18nextProvider>
    );
}

function PublicationStory(args: { locale?: string; completed?: boolean; unresolved?: boolean }) {
    const inRouter = useInRouterContext();
    const [router] = useState(() => createMemoryRouter([{ path: '*', element: <PublicationFixture {...args} /> }]));
    useEffect(() => () => router.dispose(), [router]);
    return inRouter ? <PublicationFixture {...args} /> : <RouterProvider router={router} />;
}

const meta = {
    title: 'Extensions/Store Locator/Completed Change',
    component: PublicationStory,
    parameters: { layout: 'centered' },
    tags: ['interaction', 'store-switch-integration'],
} satisfies Meta<typeof PublicationStory>;
export default meta;
type Story = StoryObj<typeof meta>;
export const BeforeChange: Story = { args: { locale: 'en-GB' } };
export const UnitedKingdom: Story = { args: { locale: 'en-GB', completed: true } };
export const France: Story = { args: { locale: 'fr-FR', completed: true } };
export const CompleteChange: Story = {
    args: { locale: 'en-GB' },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByTestId('total')).toHaveTextContent('£10.00');
        await userEvent.click(canvas.getByRole('button', { name: 'Complete change' }));
        await expect(canvas.getByTestId('total')).toHaveTextContent('£20.00');
        await expect(canvas.getByRole('status')).toHaveTextContent('Store changed to Store B.');
    },
};

export const ReviewRequiredUnitedKingdom: Story = { args: { locale: 'en-GB', completed: true, unresolved: true } };
export const ReviewRequiredFrance: Story = { args: { locale: 'fr-FR', completed: true, unresolved: true } };
