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
import { createInstance } from 'i18next';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { I18nextProvider } from 'react-i18next';
import { render as rtlRender, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ConfigWrapper } from '@/test-utils/context-provider';
import { describe, expect, it } from 'vitest';
import { useCartFulfillmentTranslation } from './use-cart-fulfillment-translation';

const render = (element: ReactElement) => rtlRender(element, { wrapper: ConfigWrapper });

function Label({ label = 'fulfillment.choosePickup' }: { label?: string }) {
    const t = useCartFulfillmentTranslation();
    return <p>{t(label)}</p>;
}

function HoldLabel({ count }: { count: number }) {
    const t = useCartFulfillmentTranslation();
    return <p>{t('fulfillment.heldMinutes', { count, minutes: count })}</p>;
}

function HoldHoursLabel({ count }: { count: number }) {
    const t = useCartFulfillmentTranslation();
    return <p>{t('fulfillment.heldHours', { count, hours: 1, minutes: count })}</p>;
}

describe('cart fulfillment translations', () => {
    it('preserves a merchant hours label when plural minutes are supplied', async () => {
        const i18n = createInstance();
        await i18n.init({
            lng: 'en-US',
            resources: { 'en-US': { cart: { fulfillment: { heldHours: 'Merchant {{hours}}:{{minutes}}' } } } },
            interpolation: { escapeValue: false },
        });
        render(
            <I18nextProvider i18n={i18n}>
                <HoldHoursLabel count={30} />
            </I18nextProvider>
        );
        expect(screen.getByText('Merchant 1:30')).toBeVisible();
    });
    it('preserves a merchant hold label when plural counts are supplied', async () => {
        const i18n = createInstance();
        await i18n.init({
            lng: 'en-US',
            resources: { 'en-US': { cart: { fulfillment: { heldMinutes: 'Merchant {{minutes}}' } } } },
            interpolation: { escapeValue: false },
        });
        render(
            <I18nextProvider i18n={i18n}>
                <HoldLabel count={26} />
            </I18nextProvider>
        );
        expect(screen.getByText('Merchant 26')).toBeVisible();
    });
    it('uses the merchant override before the cart-only default', async () => {
        const i18n = createInstance();
        await i18n.init({
            lng: 'en-GB',
            resources: { 'en-GB': { cart: { fulfillment: { choosePickup: 'Merchant pickup label' } } } },
        });
        render(
            <I18nextProvider i18n={i18n}>
                <Label />
            </I18nextProvider>
        );
        expect(screen.getByText('Merchant pickup label')).toBeVisible();
    });
    it('uses the cart recovery default while allowing a merchant override', async () => {
        const i18n = createInstance();
        await i18n.init({ lng: 'en-GB', resources: { 'en-GB': { cart: {} } } });
        const { rerender } = render(
            <I18nextProvider i18n={i18n}>
                <Label label="mutationUnconfirmed" />
            </I18nextProvider>
        );
        expect(screen.getByText(/Your request will not be repeated automatically/)).toBeVisible();
        i18n.addResource('en-GB', 'cart', 'mutationUnconfirmed', 'Merchant recovery message');
        rerender(
            <I18nextProvider i18n={i18n}>
                <Label label="mutationUnconfirmed" />
            </I18nextProvider>
        );
        expect(screen.getByText('Merchant recovery message')).toBeVisible();
    });
    it('uses a French cart-selection default and preserves merchant overrides', async () => {
        const i18n = createInstance();
        await i18n.init({
            lng: 'fr-FR',
            resources: { 'fr-FR': { cart: { selection: { confirmTitle: 'Titre marchand' } } } },
        });
        const { rerender } = render(
            <I18nextProvider i18n={i18n}>
                <Label label="selection.confirmTitle" />
            </I18nextProvider>
        );
        expect(screen.getByText('Titre marchand')).toBeVisible();
        rerender(
            <I18nextProvider i18n={i18n}>
                <Label label="selection.failed" />
            </I18nextProvider>
        );
        expect(screen.getByText(/suppression n’a pas pu être confirmée/i)).toBeVisible();
    });
    it('uses the storefront fallback for an unsupported locale and honors an active-locale override', async () => {
        const i18n = createInstance();
        await i18n.init({ lng: 'de-DE', fallbackLng: false, resources: { 'de-DE': { cart: {} } } });
        const config = { ...mockConfig, i18n: { ...mockConfig.i18n, fallbackLng: 'fr-FR' } };
        const { rerender } = render(
            <ConfigProvider config={config}>
                <I18nextProvider i18n={i18n}>
                    <Label label="selection.select" />
                </I18nextProvider>
            </ConfigProvider>
        );
        expect(screen.getByText('Sélectionner des articles')).toBeVisible();
        i18n.addResource('de-DE', 'cart', 'selection.select', 'Händlerauswahl');
        rerender(
            <ConfigProvider config={config}>
                <I18nextProvider i18n={i18n}>
                    <Label label="selection.select" />
                </I18nextProvider>
            </ConfigProvider>
        );
        expect(screen.getByText('Händlerauswahl')).toBeVisible();
    });
    it('follows the configured fallback language for a locale without defaults', async () => {
        const i18n = createInstance();
        await i18n.init({
            lng: 'de-DE',
            fallbackLng: 'en-GB',
            resources: { 'de-DE': { cart: {} }, 'en-GB': { cart: {} } },
        });
        render(
            <I18nextProvider i18n={i18n}>
                <Label />
            </I18nextProvider>
        );
        expect(screen.getByText('Choose a collection slot')).toBeVisible();
    });
});
