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
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import enGB from '@/lib/cart/locales/en-GB.json';
import enUS from '@/lib/cart/locales/en-US.json';
import frFR from '@/lib/cart/locales/fr-FR.json';

/** Cart-only defaults stay with the cart bundle. Merchant cart translations still take precedence. */
export function useCartFulfillmentTranslation() {
    const { t, i18n } = useTranslation('cart');
    const config = useConfig();
    const languages = [i18n.language, config.i18n.fallbackLng, ...(i18n.languages ?? [])];
    const language = languages.find((value) => value === 'en-GB' || value === 'en-US' || value === 'fr-FR');
    const defaults = language === 'en-GB' ? enGB : language === 'fr-FR' ? frFR : enUS;
    return useCallback(
        (key: string, options?: Record<string, string | number>) => {
            const [group, name] = key.split('.') as [keyof typeof defaults, string | undefined];
            const value = defaults[group];
            const defaultValue =
                (typeof value === 'string' ? value : name && value?.[name as keyof typeof value]) || key;
            const defaultValue_other =
                typeof value === 'object' && name ? value?.[`${name}_other` as keyof typeof value] : undefined;
            return t(key, { defaultValue, ...(defaultValue_other ? { defaultValue_other } : {}), ...options });
        },
        [defaults, t]
    );
}
