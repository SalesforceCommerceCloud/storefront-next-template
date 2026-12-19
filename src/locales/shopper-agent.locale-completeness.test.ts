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
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The shopper agent's header text, disclaimer, and identity-link error toast come from the
 * `shopperAgent` namespace. Keep them translated in every locale.
 */
const LOCALES_DIR = resolve(__dirname);
const KEYS = ['headerText', 'disclaimerMarkdown', 'sessionError'] as const;

const supportedLocales = readdirSync(LOCALES_DIR).filter((name) => statSync(resolve(LOCALES_DIR, name)).isDirectory());
const nonEnglishLocales = supportedLocales.filter((locale) => !locale.startsWith('en-'));

const shopperAgentOf = (locale: string): Record<string, unknown> => {
    const json = JSON.parse(readFileSync(resolve(LOCALES_DIR, locale, 'translations.json'), 'utf-8'));
    return (json.shopperAgent ?? {}) as Record<string, unknown>;
};

const englishShopperAgent = shopperAgentOf('en-US');

describe('shopperAgent locale completeness', () => {
    it('discovers the supported locales and English reference values', () => {
        expect(nonEnglishLocales.length).toBeGreaterThan(0);
        for (const key of KEYS) {
            expect(typeof englishShopperAgent[key]).toBe('string');
        }
    });

    it.each(supportedLocales)('%s defines every shopperAgent key as a non-empty string', (locale) => {
        const shopperAgent = shopperAgentOf(locale);
        for (const key of KEYS) {
            const value = shopperAgent[key];
            expect(typeof value, `${locale} shopperAgent.${key}`).toBe('string');
            expect((value as string).trim(), `${locale} shopperAgent.${key}`).not.toBe('');
        }
    });

    it.each(nonEnglishLocales)('%s translates the shopperAgent labels instead of copying English', (locale) => {
        const shopperAgent = shopperAgentOf(locale);
        for (const key of KEYS) {
            expect(shopperAgent[key], `${locale} shopperAgent.${key}`).not.toBe(englishShopperAgent[key]);
        }
    });
});
