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
import { I18nextProvider } from 'react-i18next';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import enUS from '@/locales/en-US/translations.json';
import enGB from '@/locales/en-GB/translations.json';
import frFR from '@/locales/fr-FR/translations.json';
import { OrderOptions } from './order-options';

it.each([
    ['en-US', enUS],
    ['en-GB', enGB],
    ['fr-FR', frFR],
] as const)('labels a removed catalog option in base %s without locale or vertical fallback', async (locale, resources) => {
    const i18n = createInstance();
    await i18n.init({ lng: locale, fallbackLng: false, resources: { [locale]: resources }, defaultNS: 'account' });
    render(
        <I18nextProvider i18n={i18n}>
            <OrderOptions item={{ optionItems: [{ optionId: 'cut', optionValueId: 'thick' }] }} />
        </I18nextProvider>
    );
    expect(screen.getByText('Option:')).toBeInTheDocument();
    expect(screen.getByText('thick')).toBeInTheDocument();
    expect(screen.queryByText('groceryOrders.option:')).not.toBeInTheDocument();
});
