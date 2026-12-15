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
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import enGB from '@/extensions/store-locator/locales/en-GB/translations.json';

// System under test
import { useStoreLocatorForm } from './use-store-locator-form';

// Mock store provider used by the hook
const mockStore = {
    searchByForm: vi.fn(),
    searchParams: undefined as any,
};

vi.mock('@/extensions/store-locator/providers/store-locator', () => ({
    useStoreLocator: (selector: any) => selector(mockStore),
}));
describe('useStoreLocatorForm', () => {
    beforeEach(() => {
        mockStore.searchByForm.mockClear();
        mockStore.searchParams = undefined;
    });

    test('onSubmit calls searchByForm with provided data', () => {
        const { result } = renderHook(() => useStoreLocatorForm());
        result.current.onSubmit({ countryCode: 'US', postalCode: '94105' });
        expect(mockStore.searchByForm).toHaveBeenCalledWith({ countryCode: 'US', postalCode: '94105' });
    });

    test('form initializes with store searchParams and resets when it changes', async () => {
        mockStore.searchParams = { countryCode: 'US', postalCode: '94105' };
        const { result, rerender } = renderHook(() => useStoreLocatorForm());
        expect(result.current.form.getValues()).toEqual({ countryCode: 'US', postalCode: '94105' });

        // change store searchParams and rerender — hook should reset form values
        mockStore.searchParams = { countryCode: 'CA', postalCode: 'M5H 2N2' };
        rerender();

        await waitFor(() => {
            expect(result.current.form.getValues()).toEqual({ countryCode: 'CA', postalCode: 'M5H 2N2' });
        });
    });
});

test('uses only the loaded locator namespace when the search form first mounts', async () => {
    mockStore.searchParams = undefined;
    const i18n = createInstance();
    const pending: Array<() => void> = [];
    const read = vi.fn((_language: string, _namespace: string, done: (error: null, data: object) => void) => {
        pending.push(() => done(null, {}));
    });
    i18n.use({ type: 'backend' as const, read });
    await i18n.init({
        lng: 'en-GB',
        load: 'currentOnly',
        fallbackLng: false,
        defaultNS: 'translation',
        ns: ['extStoreLocator'],
        partialBundledLanguages: true,
        resources: { 'en-GB': { extStoreLocator: enGB } },
        react: { useSuspense: true },
    });
    try {
        const { result } = renderHook(() => useStoreLocatorForm(), {
            wrapper: ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>,
        });
        expect(result.current?.form.getValues()).toEqual({ countryCode: '', postalCode: '' });
        expect(read).not.toHaveBeenCalled();
    } finally {
        await act(async () => {
            pending.forEach((done) => done());
            await i18n.loadNamespaces([]);
        });
    }
});
