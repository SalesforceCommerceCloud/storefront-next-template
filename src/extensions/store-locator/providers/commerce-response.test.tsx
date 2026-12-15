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
import { Suspense, use, useState } from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StoreLocatorContext, useStoreCommerceState } from '@/extensions/store-locator/providers/context';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
import { StoreLocatorStateProvider } from '@/extensions/store-locator/providers/store-locator';
import { withCommerceResponse } from '@/extensions/store-locator/providers/commerce-response';

vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({ useSite: () => ({ site: { id: 'site' } }) }));

const Quote = withCommerceResponse(
    ({ loaderData }: { loaderData: { contextRevision?: string; total: number; deferred?: Promise<string> } }) => (
        <>
            <p>{loaderData.total}</p>
            <Suspense fallback={<p>Details pending</p>}>
                {loaderData.deferred && <Deferred value={loaderData.deferred} />}
            </Suspense>
        </>
    ),
    <p>Refreshing</p>
);
function Deferred({ value }: { value: Promise<string> }) {
    return <p>{use(value)}</p>;
}

describe('loader presentation fencing', () => {
    it('suppresses reordered critical/deferred loaders, Back/Forward values and same-store identity quotes', async () => {
        const store = createStoreLocatorStore({ contextRevision: 'opaque-z', identityScope: 'guest' });
        let resolve!: (value: string) => void;
        const old = {
            contextRevision: 'opaque-z',
            total: 10,
            deferred: new Promise<string>((done) => {
                resolve = done;
            }),
        };
        const view = (source: typeof old | { contextRevision: string; total: number }) => (
            <StoreLocatorContext.Provider value={store}>
                <Quote loaderData={source} />
            </StoreLocatorContext.Provider>
        );
        let rendered!: ReturnType<typeof render>;
        await act(async () => {
            rendered = render(view(old));
            await Promise.resolve();
        });
        expect(screen.getByText('10')).toBeInTheDocument();
        // Deliberately reverse lexical order: revisions support equality only.
        await act(async () => {
            store.setState({ contextRevision: 'opaque-a', selectionRevision: 2 });
            await Promise.resolve();
        });
        expect(screen.getByText('10')).not.toBeVisible();
        await act(async () => {
            resolve('Old offer');
            await old.deferred;
        });
        expect(screen.getByText('Old offer')).not.toBeVisible();
        const current = { contextRevision: 'opaque-a', total: 20 };
        rendered.rerender(view(current));
        expect(screen.getByText('20')).toBeInTheDocument();
        rendered.rerender(view(old));
        expect(screen.getByText('Refreshing')).toBeInTheDocument();
        rendered.rerender(view(current));
        act(() => {
            store.setState({ generation: 1, identityScope: 'registered' });
        });
        expect(screen.getByText('20')).not.toBeVisible();
        rendered.rerender(view({ ...current, total: 30 }));
        expect(screen.getByText('30')).toBeInTheDocument();
    });
    it('accepts the new identity loader when its root source commits a generation before paint', async () => {
        const guestSelection = Promise.resolve({ selectedStoreInfo: null, error: null });
        const registeredSelection = Promise.resolve({ selectedStoreInfo: null, error: null });
        const view = (registered: boolean) => (
            <StoreLocatorStateProvider
                identity={registered ? 'registered' : 'guest'}
                contextRevision={registered ? 'B' : 'A'}
                selectedStoreResolution={registered ? registeredSelection : guestSelection}>
                <Quote loaderData={{ contextRevision: registered ? 'B' : 'A', total: registered ? 30 : 10 }} />
            </StoreLocatorStateProvider>
        );
        let rendered!: ReturnType<typeof render>;
        await act(async () => {
            rendered = render(view(false));
            await guestSelection;
        });
        expect(screen.getByText('10')).toBeInTheDocument();
        await act(async () => {
            rendered.rerender(view(true));
            await registeredSelection;
        });
        expect(screen.getByText('30')).toBeInTheDocument();
        expect(screen.queryByText('Refreshing')).not.toBeInTheDocument();
    });

    it('retains legacy rendering without the optional selection provider', () => {
        render(<Quote loaderData={{ total: 10 }} />);
        expect(screen.getByText('10')).toBeInTheDocument();
    });
});

it('preserves local page state across pending selection while suppressing obsolete commerce', () => {
    const store = createStoreLocatorStore({ contextRevision: 'A', wholeBasketSwitchEnabled: true });
    function Form() {
        const [value, setValue] = useState('');
        return <input aria-label="Local draft" value={value} onChange={(event) => setValue(event.target.value)} />;
    }
    const Route = withCommerceResponse(Form, <p>Refreshing</p>);
    render(
        <StoreLocatorContext.Provider value={store}>
            <Route loaderData={{ contextRevision: 'A' }} />
        </StoreLocatorContext.Provider>
    );
    fireEvent.change(screen.getByLabelText('Local draft'), { target: { value: 'keep my draft' } });
    act(() => store.setState({ selectionPending: true }));
    expect(screen.getByLabelText('Local draft')).not.toBeVisible();
    act(() => store.setState({ selectionPending: false }));
    expect(screen.getByLabelText('Local draft')).toHaveValue('keep my draft');
});
it('does not re-render commerce consumers for locator dialog and search changes', () => {
    const store = createStoreLocatorStore({ contextRevision: 'A' });
    let renders = 0;
    const { result } = renderHook(
        () => {
            renders++;
            return useStoreCommerceState();
        },
        {
            wrapper: ({ children }) => (
                <StoreLocatorContext.Provider value={store}>{children}</StoreLocatorContext.Provider>
            ),
        }
    );
    const initial = result.current;
    act(() => store.setState({ isOpen: true, searchResult: { success: true } }));
    expect(renders).toBe(1);
    expect(result.current).toBe(initial);
    act(() => store.setState({ contextRevision: 'B' }));
    expect(result.current?.contextRevision).toBe('B');
    expect(renders).toBe(2);
});

it('retains the ordinary shopping shell during a non-opt-in preference change', () => {
    const store = createStoreLocatorStore({ contextRevision: 'A' });
    render(
        <StoreLocatorContext.Provider value={store}>
            <Quote loaderData={{ contextRevision: 'A', total: 10 }} />
        </StoreLocatorContext.Provider>
    );
    act(() => store.setState({ selectionPending: true, selectionRevision: 1 }));
    expect(screen.getByText('10')).toBeVisible();
    act(() => store.setState({ contextRevision: 'B' }));
    expect(screen.getByText('10')).not.toBeVisible();
});
