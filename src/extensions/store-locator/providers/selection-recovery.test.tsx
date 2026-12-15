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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import StoreSelectionCoordinator, {
    SelectionFeedback,
    useStoreSelection,
    useStoreSelectionFeedbackHost,
} from './selection';
import { StoreLocatorContext } from './context';
import { createStoreLocatorStore } from '../stores/store-locator-store';
import en from '../locales/en-GB/translations.json';
import type { StoreChangeInspection } from '../lib/store-change';

vi.mock('@/components/toast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ authContextVersion: 'auth-generation' }) }));
vi.mock('@/hooks/use-auth-fetcher', async () => ({ useAuthFetcher: (await import('react-router')).useFetcher }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ useConfig: () => ({ url: {} }) }));
vi.mock('@salesforce/storefront-next-runtime/site-context', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/site-context')>()),
    useSite: () => ({ site: { id: 'site' }, locale: { id: 'fr-FR' }, currency: 'GBP' }),
}));
const observation: StoreChangeInspection = {
    status: 'observed',
    lineCount: 1,
    calculation: 'unverified',
    checkoutReady: false,
    canMutate: false,
    choices: {
        expectedRevision: 'native-observation',
        stores: ['A', 'B', 'C'].map((id) => ({ id, name: `Store ${id}` })),
        modes: ['pickup', 'delivery'],
    },
};
let router: ReturnType<typeof createMemoryRouter>;
afterEach(() => router?.dispose());
beforeEach(() => vi.clearAllMocks());
async function setup(
    reply: () => StoreChangeInspection | Response | Promise<StoreChangeInspection | Response> = () => observation,
    mutation?: () => unknown
) {
    const store = createStoreLocatorStore({
        identityScope: 'guest',
        contextRevision: 'old',
        isOpen: true,
        selectedStoreInfo: { id: 'A', name: 'Store A', inventoryId: 'stock-A', fulfillmentMode: 'pickup' },
        unverifiedStoreChange: { status: 'recovering', operationId: 'old-operation' },
        selectionError: 'outcome_unknown',
    });
    const reads = vi.fn(reply);
    const writes = vi.fn(async ({ request }: { request: Request }) => {
        const data = await request.formData();
        return mutation
            ? mutation()
            : { success: false, code: 'STORE_CART_STALE', requestedStore: data.get('storeId') };
    });
    const bodies: FormData[] = [];
    const i18n = createInstance();
    await i18n.init({ lng: 'fr-FR', fallbackLng: 'en-GB', resources: { 'en-GB': { extStoreLocator: en } } });
    function Choices() {
        const { select, confirmedChangesEnabled } = useStoreSelection();
        useStoreSelectionFeedbackHost();
        return (
            <>
                <output data-testid="confirmed-policy">{String(confirmedChangesEnabled)}</output>
                {['A', 'B', 'C'].map((id) => (
                    <button
                        key={id}
                        onClick={() =>
                            select({ id, name: `Store ${id}`, inventoryId: `stock-${id}`, fulfillmentMode: 'pickup' })
                        }>
                        Store {id}
                    </button>
                ))}
                <SelectionFeedback
                    retry={() => {
                        throw new Error('Dedicated retry must not be used');
                    }}
                />
            </>
        );
    }
    router = createMemoryRouter([
        {
            path: '/',
            element: (
                <I18nextProvider i18n={i18n}>
                    <StoreLocatorContext.Provider value={store}>
                        <StoreSelectionCoordinator confirmedChangesEnabled>
                            <Choices />
                        </StoreSelectionCoordinator>
                    </StoreLocatorContext.Provider>
                </I18nextProvider>
            ),
        },
        { path: '/resource/store-change-status', loader: () => reads(), shouldRevalidate: () => false },
        {
            path: '/action/set-selected-store',
            action: async (args) => {
                bodies.push(await args.request.clone().formData());
                return writes(args);
            },
        },
    ]);
    render(<RouterProvider router={router} />);
    return { store, reads, writes, bodies };
}
it('retries every explicit store choice with a fresh inspection and new operation, without a separate button', async () => {
    const test = await setup();
    expect(screen.getByRole('alert')).toHaveTextContent('Select a store to try again.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByTestId('confirmed-policy')).toHaveTextContent('true');
    expect(test.reads).not.toHaveBeenCalled();
    for (const [index, id] of ['A', 'B', 'C'].entries()) {
        fireEvent.click(screen.getByRole('button', { name: `Store ${id}` }));
        await waitFor(() => expect(test.writes).toHaveBeenCalledTimes(index + 1));
        await waitFor(() => expect(test.store.getState().selectionPending).toBe(false));
        expect(test.bodies[index].get('storeId')).toBe(id);
        expect(test.bodies[index].get('expectedRevision')).toBe('native-observation');
        expect(test.bodies[index].has('paymentResetVersion')).toBe(false);
        expect(test.store.getState().unverifiedStoreChange).not.toBeNull();
    }
    expect(test.reads).toHaveBeenCalledTimes(3);
    expect(new Set(test.bodies.map((body) => body.get('operationId'))).size).toBe(3);
});
it('re-enables selection after failed inspection and permits another store choice', async () => {
    let failed = true;
    const test = await setup(() =>
        failed
            ? { status: 'unverified', calculation: 'unverified', checkoutReady: false, canMutate: false }
            : observation
    );
    fireEvent.click(screen.getByRole('button', { name: 'Store B' }));
    await waitFor(() => expect(test.reads).toHaveBeenCalledOnce());
    await waitFor(() => expect(test.store.getState().selectionPending).toBe(false));
    expect(test.writes).not.toHaveBeenCalled();
    failed = false;
    fireEvent.click(screen.getByRole('button', { name: 'Store C' }));
    await waitFor(() => expect(test.writes).toHaveBeenCalledOnce());
    expect(test.bodies[0].get('storeId')).toBe('C');
});
it('coalesces pending choices and cancels inspection when the chooser closes', async () => {
    let resolve!: (value: StoreChangeInspection) => void;
    const response = new Promise<StoreChangeInspection>((done) => {
        resolve = done;
    });
    const test = await setup(() => response);
    fireEvent.click(screen.getByRole('button', { name: 'Store B' }));
    fireEvent.click(screen.getByRole('button', { name: 'Store C' }));
    await waitFor(() => expect(test.reads).toHaveBeenCalledOnce());
    act(() => test.store.getState().close());
    await waitFor(() => expect(test.store.getState().selectionPending).toBe(false));
    await act(async () => {
        resolve(observation);
        await response;
    });
    expect(test.writes).not.toHaveBeenCalled();
});
it.each([
    'generation',
    'session',
    'selectionRevision',
] as const)('rejects a late inspection after %s changes', async (field) => {
    let resolve!: (value: StoreChangeInspection) => void;
    const response = new Promise<StoreChangeInspection>((done) => {
        resolve = done;
    });
    const test = await setup(() => response);
    fireEvent.click(screen.getByRole('button', { name: 'Store B' }));
    await waitFor(() => expect(test.reads).toHaveBeenCalledOnce());
    act(() => test.store.setState({ [field]: test.store.getState()[field] + 1, selectionPending: false }));
    await act(async () => {
        resolve(observation);
        await response;
    });
    expect(test.writes).not.toHaveBeenCalled();
});
it('does not submit a choice excluded from the fresh native options', async () => {
    const test = await setup(() => ({
        ...observation,
        choices: { expectedRevision: 'fresh', stores: [{ id: 'A', name: 'Store A' }], modes: ['pickup'] },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Store B' }));
    await waitFor(() => expect(test.reads).toHaveBeenCalledOnce());
    await waitFor(() => expect(test.store.getState().selectionPending).toBe(false));
    expect(test.writes).not.toHaveBeenCalled();
});

it('hides the previous failure throughout inspection and switching, then shows it only after failure', async () => {
    let resolveRead!: (value: StoreChangeInspection) => void;
    let resolveWrite!: (value: { success: boolean; code: string }) => void;
    const inspection = new Promise<StoreChangeInspection>((resolve) => {
        resolveRead = resolve;
    });
    const mutation = new Promise<{ success: boolean; code: string }>((resolve) => {
        resolveWrite = resolve;
    });
    const test = await setup(
        () => inspection,
        () => mutation
    );
    const message = 'We couldn’t confirm your store change. Select a store to try again.';
    expect(screen.getByText(message)).toBeInTheDocument();
    // Reopening a chooser may clear its transient error code; uncertainty still needs feedback while idle.
    act(() => test.store.setState({ selectionError: null }));
    expect(screen.getByText(message)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Store B' }));
    await waitFor(() => expect(test.reads).toHaveBeenCalledOnce());
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(screen.getByText('Checking your preferred store…')).toBeInTheDocument();
    await act(async () => {
        resolveRead(observation);
        await inspection;
    });
    await waitFor(() => expect(test.writes).toHaveBeenCalledOnce());
    expect(test.store.getState().selectionPending).toBe(true);
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await act(async () => {
        resolveWrite({ success: false, code: 'STORE_CART_STALE' });
        await mutation;
    });
    await waitFor(() => expect(screen.getByText(message)).toBeInTheDocument());
    expect(test.store.getState().selectionPending).toBe(false);
});

it('unlocks radio retries after an empty inspection without dispatching a write', async () => {
    const test = await setup(() => new Response(null, { status: 204 }));
    fireEvent.click(screen.getByRole('button', { name: 'Store B' }));
    await waitFor(() => expect(test.reads).toHaveBeenCalledOnce());
    await waitFor(() => expect(test.store.getState().selectionPending).toBe(false));
    expect(test.writes).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').closest('[aria-live]')).toBeNull();
});
