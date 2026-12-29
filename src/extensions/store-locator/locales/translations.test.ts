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
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createInstance } from 'i18next';

it('preserves preference keys and resolves operation labels through fallback in all 17 source locales', async () => {
    const fallback = JSON.parse(readFileSync(resolve(__dirname, 'en-GB/translations.json'), 'utf8'));
    const locales = readdirSync(__dirname, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    expect(locales).toHaveLength(17);
    for (const locale of locales) {
        const extension = JSON.parse(readFileSync(resolve(__dirname, locale.name, 'translations.json'), 'utf8'));
        const feedback = extension.storeLocator.selection;
        const isEnglish = ['en-US', 'en-GB'].includes(locale.name);
        if (isEnglish) expect(extension.storeLocator.recovery).toBeDefined();
        const recovery = { ...fallback.storeLocator.recovery, ...extension.storeLocator.recovery };
        expect(Object.keys(recovery).sort()).toEqual([
            'checkAgain',
            'chooseForExistingCart',
            'continueChange',
            'inspectCurrent',
            'readbackAssignments',
            'readbackItems',
            'readbackMatch',
            'readbackNeedsUpdate',
            'readbackPending',
            'readbackStore',
            'readbackTitle',
            'readbackUnknown',
            'retryMessage',
            'title',
            'unavailable',
        ]);
        for (const text of Object.values(recovery)) expect(String(text).trim()).not.toBe('');
        if (!isEnglish) {
            expect(extension.storeLocator.recovery).toBeUndefined();
            if (locale.name === 'fr-FR') expect(extension.storeLocator.cartReview).toBeDefined();
            else expect(extension.storeLocator.cartReview).toBeUndefined();
            if (locale.name !== 'fr-FR') expect(feedback.completed).toBeUndefined();
            const instance = createInstance();
            await instance.init({
                lng: locale.name,
                fallbackLng: 'en-GB',
                resources: { 'en-GB': { extStoreLocator: fallback }, [locale.name]: { extStoreLocator: extension } },
            });
            expect(instance.t('extStoreLocator:storeLocator.cartReview.title', { store: 'B' })).toBe(
                locale.name === 'fr-FR' ? 'Vérifier vos articles pour B' : 'Review your items for B'
            );
            expect(instance.t('extStoreLocator:storeLocator.selection.completed', { store: 'B' })).toBe(
                locale.name === 'fr-FR' ? 'Votre magasin est désormais B.' : 'Store changed to B.'
            );
            if (locale.name === 'fr-FR') {
                for (const available of [1, 2]) {
                    expect(
                        instance.t('extStoreLocator:storeLocator.cartReview.insufficient', { available, requested: 5 })
                    ).toContain(`Quantité disponible : ${available} sur les 5 unités`);
                }
            }
            expect(instance.t('extStoreLocator:storeLocator.recovery.retryMessage')).toBe(
                'We couldn’t confirm your store change. Select a store to try again.'
            );
            expect(instance.t('extStoreLocator:storeLocator.recovery.readbackTitle')).toBe(
                fallback.storeLocator.recovery.readbackTitle
            );
        }
        const feedbackKeys = ['checking', 'clearing', 'completed', 'error', 'retry', 'saving', 'unknown'];
        const newEnglishKeys = [
            'bonusRemoved',
            'multipleDeliveryGroups',
            'returnToCheckout',
            'paymentBlocked',
            'paymentResetCancel',
            'paymentResetConfirm',
            'paymentResetDescription',
            'paymentResetDone',
            'paymentResetTitle',
        ];
        expect(Object.keys(feedback).sort()).toEqual(
            isEnglish
                ? [...feedbackKeys, ...newEnglishKeys].sort()
                : locale.name === 'fr-FR'
                  ? feedbackKeys
                  : feedbackKeys.filter((key) => key !== 'completed')
        );
        const instance = createInstance();
        await instance.init({
            lng: locale.name,
            fallbackLng: 'en-GB',
            resources: { 'en-GB': { extStoreLocator: fallback }, [locale.name]: { extStoreLocator: extension } },
        });
        for (const key of newEnglishKeys)
            expect(instance.t(`extStoreLocator:storeLocator.selection.${key}`)).toBe(
                isEnglish ? feedback[key] : fallback.storeLocator.selection[key]
            );
        expect(feedback.checking).not.toBe(feedback.saving);
        for (const text of Object.values(feedback)) expect(String(text).trim()).not.toBe('');
        const account = JSON.parse(
            readFileSync(resolve(__dirname, '../../../locales', locale.name, 'translations.json'), 'utf8')
        ).account.storePreferences.preferredStore;
        expect(Object.keys(account)).not.toContain('clearStore');
        expect(Object.keys(account)).not.toContain('sharedProfile' + 'ClearWarning');
    }
});
