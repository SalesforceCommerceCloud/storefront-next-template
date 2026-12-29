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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import { createInstance } from 'i18next';
import { expect, it } from 'vitest';
import enGB from './en-GB/translations.json';
import enUS from './en-US/translations.json';
import frFR from './fr-FR/translations.json';

it('provides the translated slot guidance in both English resources and retains the checkout fee notice', async () => {
    for (const key of Object.keys(frFR)) {
        expect(enGB).toHaveProperty(key);
        expect(enUS).toHaveProperty(key);
    }
    const i18n = createInstance();
    await i18n.init({ lng: 'fr-FR', resources: { 'fr-FR': { extDeliverySlots: frFR } } });
    expect(i18n.t('extDeliverySlots:holdNotice', { duration: '30 minutes' })).toContain('frais sont définitifs');
    expect(i18n.t('extDeliverySlots:bookingLeadTime', { duration: '2 heures' })).toContain('2 heures');
});
