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
import { afterEach, expect, it, vi } from 'vitest';
import { useState, type ReactElement } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '@/locales/en-GB';
import fr from '@/locales/fr-FR';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import { AuthContext } from '@/providers/auth';
import type { CartSubstituteChoices } from '@/lib/cart/substitutes';
import CartSubstitutionButton from './cart-substitution-button';

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
const product = {
    itemId: 'line',
    productId: 'apple',
    id: 'apple',
    productName: 'Apples',
    quantity: 2,
    type: { item: true },
    inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
};
const basket = { basketId: 'cart', lastModified: 'v1', currency: 'GBP', productItems: [product] };
const choices = (): CartSubstituteChoices => ({
    basketId: 'cart',
    basketLastModified: 'v1',
    currency: 'GBP',
    itemId: 'line',
    productId: 'apple',
    quantity: 2,
    categoryId: 'fruit',
    products: [{ productId: 'pear', name: 'Fresh pears', unitPrice: 3.75 }],
});
const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('@/components/toast', () => ({ useToast: () => ({ addToast }) }));
afterEach(() => {
    cleanup();
    addToast.mockClear();
});
function setup(
    reply: (args: LoaderFunctionArgs) => unknown = () => ({ success: true, choices: choices() }),
    locale = 'en-GB',
    wrap: (children: ReactElement) => ReactElement = (children) => children,
    actionReply: (args: ActionFunctionArgs) => unknown = () => ({ success: true }),
    productOverride: Partial<typeof product> = {}
) {
    let setAuth!: (value: string) => void, setVersion!: (value: string) => void;
    let setCatalog!: (value: Partial<typeof product>) => void;
    const i18n = createInstance();
    void i18n.init({
        lng: locale,
        fallbackLng: 'en-GB',
        initImmediate: false,
        resources: { 'en-GB': { cart: en.cart }, 'fr-FR': { cart: fr.cart } },
    });
    const loader = vi.fn(reply),
        action = vi.fn(actionReply);
    function Root() {
        const [version, updateVersion] = useState('v1'),
            [auth, updateAuth] = useState('auth-v1');
        const [catalog, updateCatalog] = useState(productOverride);
        setCatalog = updateCatalog;
        setAuth = updateAuth;
        setVersion = updateVersion;
        return (
            <AllProvidersWrapper
                config={{
                    ...mockConfig,
                    pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, enableSubstitutions: true } },
                }}
                currency="GBP">
                <AuthContext.Provider value={{ userType: 'guest', authContextVersion: auth }}>
                    <I18nextProvider i18n={i18n}>
                        {wrap(
                            <CartSubstitutionButton
                                basket={{ ...basket, lastModified: version }}
                                product={{ ...product, ...catalog }}
                            />
                        )}
                    </I18nextProvider>
                </AuthContext.Provider>
            </AllProvidersWrapper>
        );
    }
    const router = createMemoryRouter(
        [
            { path: '/cart', Component: Root },
            { path: '/resource/cart-substitutes', loader, action },
            { path: '/action/cart-item-substitute', action },
        ],
        { initialEntries: ['/cart'] }
    );
    render(<RouterProvider router={router} />);
    return { loader, action, setAuth, setVersion, setCatalog, router };
}
it('opens live read-only category selection with switch gates disabled and sends only the item/auth binding', async () => {
    const test = setup(({ request }) => {
        const url = new URL(request.url);
        expect(url.pathname).toBe('/resource/cart-substitutes');
        expect(Object.fromEntries(url.searchParams)).toEqual({ itemId: 'line', __authContext: 'auth-v1' });
        return { success: true, choices: choices() };
    });
    expect(test.loader).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    expect(await screen.findByRole('button', { name: 'Swap for Fresh pears' })).toBeEnabled();
    expect(screen.getByRole('note')).toHaveTextContent('Choose Swap to replace this item at the same quantity.');
    expect(test.action).not.toHaveBeenCalled();
    expect(basket.productItems).toEqual([product]);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    test.router.dispose();
});
it.each(['auth', 'basket'])('closes and aborts old reads when only the %s rendering scope changes', async (change) => {
    let signal: AbortSignal | undefined, resolve!: (value: unknown) => void;
    const pending = new Promise((done) => {
        resolve = done;
    });
    const test = setup(({ request }) => {
        signal = request.signal;
        return pending;
    });
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await waitFor(() => expect(test.loader).toHaveBeenCalled());
    act(() => {
        if (change === 'auth') test.setAuth('auth-v2');
        else test.setVersion('v2');
    });
    expect(signal?.aborted).toBe(true);
    await act(async () => {
        resolve({ success: true, choices: choices() });
        await pending;
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(test.action).not.toHaveBeenCalled();
    test.router.dispose();
});
it('cancels pending discovery and preserves the original basket', async () => {
    let signal: AbortSignal | undefined;
    const test = setup(({ request }) => {
        signal = request.signal;
        return new Promise(() => {});
    });
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await waitFor(() => expect(test.loader).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(signal?.aborted).toBe(true);
    expect(test.action).not.toHaveBeenCalled();
    test.router.dispose();
});
it.each([
    { success: false, code: 'CART_SUBSTITUTES_STALE' },
    { success: true, choices: { ...choices(), basketId: 'other' } },
    { success: true, choices: { ...choices(), quantity: 9 } },
])('rejects stale/mismatched choices rather than rendering selectable candidates: %j', async (response) => {
    const test = setup(() => response);
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Swap for Fresh pears' })).not.toBeInTheDocument();
    test.router.dispose();
});
it('distinguishes an empty native category window from a failed request', async () => {
    const test = setup(() => ({ success: true, choices: { ...choices(), products: [] } }));
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    expect(await screen.findByText(/No suitable substitutes/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    test.router.dispose();
});

it('keeps new labels in English fallback while formatting native prices for a French locale', async () => {
    const test = setup(undefined, 'fr-FR');
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    const swap = await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    expect(swap.closest('li')).toHaveTextContent('3,75');
    expect(screen.getByRole('heading', { name: 'Swap Apples' })).toBeInTheDocument();
    test.router.dispose();
});

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
it('closes on passive same-store inventory metadata changes without any generation/revision change', async () => {
    const store = createStoreLocatorStore({
        identityScope: 'guest',
        contextRevision: 'c1',
        selectedStoreInfo: { id: 'B', inventoryId: 'stock-B', fulfillmentMode: 'pickup' },
    });
    const test = setup(undefined, 'en-GB', (children) => (
        <StoreLocatorContext.Provider value={store}>{children}</StoreLocatorContext.Provider>
    ));
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    act(() =>
        store.setState({ selectedStoreInfo: { id: 'B', inventoryId: 'new-stock-B', fulfillmentMode: 'pickup' } })
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(test.action).not.toHaveBeenCalled();
    test.router.dispose();
});
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

it('requires explicit confirmation, binds intent to rendered auth and sends no browser quantity or price', async () => {
    const test = setup();
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    const apply = await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    expect(test.action).not.toHaveBeenCalled();
    fireEvent.click(apply);
    await waitFor(() => expect(test.action).toHaveBeenCalledTimes(1));
    const [{ request }] = test.action.mock.calls[0] as unknown as [{ request: Request }];
    expect(new URL(request.url).searchParams.get('__authContext')).toBe('auth-v1');
    expect(Object.fromEntries(await request.formData())).toEqual({
        itemId: 'line',
        productId: 'pear',
        sourceProductId: 'apple',
        basketLastModified: 'v1',
        storeId: '',
    });
    test.router.dispose();
});

it.each([
    'en-GB',
    'fr-FR',
])('keeps pending replacement locked with accessible fallback progress (%s)', async (locale) => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise((done) => {
        resolve = done;
    });
    const test = setup(undefined, locale, undefined, () => pending);
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Swap for Fresh pears' }));
    await waitFor(() => expect(test.action).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Swap for Fresh pears' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    expect(screen.getByText('Updating your basket…')).toBeVisible();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => {
        resolve({ success: false, code: 'CART_SUBSTITUTION_UNKNOWN' });
        await pending;
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Check your cart');
    expect(screen.getByRole('button', { name: 'Swap for Fresh pears' })).toHaveAttribute('aria-disabled', 'true');
    expect(test.action).toHaveBeenCalledTimes(1);
    test.router.dispose();
});

it.each([
    { inventory: undefined },
    { inventory: { id: 'site', orderable: true, stockLevel: 25, ats: 25 } },
])('hides the action for healthy or unverified cart products: %j', (patch) => {
    const test = setup(undefined, undefined, undefined, undefined, patch);
    expect(screen.queryByRole('button', { name: /for Apples$/ })).not.toBeInTheDocument();
    expect(test.loader).not.toHaveBeenCalled();
    test.router.dispose();
});
it('closes on stock recovery and requires fresh interaction if stock later falls again', async () => {
    const test = setup();
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    act(() => test.setCatalog({ inventory: { id: 'site', orderable: true, stockLevel: 25, ats: 25 } }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /for Apples$/ })).not.toBeInTheDocument();
    act(() => test.setCatalog({}));
    expect(screen.getByRole('button', { name: /for Apples$/ })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(test.action).not.toHaveBeenCalled();
    test.router.dispose();
});

it('returns focus to the generated-ID mini-cart heading when stock recovery removes the trigger', async () => {
    const test = setup(undefined, undefined, (children) => (
        <>
            <h2 data-mini-cart-heading id="radix-generated-example" tabIndex={-1}>
                Your basket
            </h2>
            {children}
        </>
    ));
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    act(() => test.setCatalog({ inventory: { id: 'site', orderable: true, stockLevel: 25, ats: 25 } }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Your basket' })).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    test.router.dispose();
});

it('does not reopen a dismissed dialog after unsupported product metadata is restored', async () => {
    const test = setup();
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    act(() => test.setCatalog({ type: { item: false } }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => test.setCatalog({}));
    expect(screen.getByRole('button', { name: /for Apples$/ })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    test.router.dispose();
});

it('loads picker code on hover but requests suggestions only once on opening', async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise((done) => {
        resolve = done;
    });
    const test = setup(() => pending);
    const trigger = screen.getByRole('button', { name: /for Apples$/ });
    expect(test.loader).not.toHaveBeenCalled();
    fireEvent.pointerOver(trigger);
    await act(async () => {
        await Promise.resolve();
    });
    expect(test.loader).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(test.action).not.toHaveBeenCalled();
    fireEvent.focusIn(trigger);
    expect(test.loader).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeVisible();
    await act(async () => {
        resolve({ success: true, choices: choices() });
        await pending;
    });
    expect(await screen.findByRole('button', { name: 'Swap for Fresh pears' })).toBeEnabled();
    expect(test.loader).toHaveBeenCalledTimes(1);
    test.router.dispose();
});

it('does not resurrect a previous completed discovery when the sheet is reopened', async () => {
    let second!: (value: unknown) => void;
    const pending = new Promise((done) => {
        second = done;
    });
    let reads = 0;
    const test = setup(() => (++reads === 1 ? { success: true, choices: choices() } : pending));
    const trigger = screen.getByRole('button', { name: /for Apples$/ });
    fireEvent.click(trigger);
    await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(trigger);
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Swap for Fresh pears' })).not.toBeInTheDocument();
    await act(async () => {
        second({ success: true, choices: { ...choices(), products: [] } });
        await pending;
    });
    expect(await screen.findByText(/No suitable substitutes/)).toBeInTheDocument();
    test.router.dispose();
});

it.each(['auth', 'basket'])('aborts opened suggestions when %s changes', async (change) => {
    let signal: AbortSignal | undefined;
    const test = setup(({ request }) => {
        signal = request.signal;
        return new Promise(() => {});
    });
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(1));
    act(() => {
        if (change === 'auth') test.setAuth('auth-v2');
        else test.setVersion('v2');
    });
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(test.action).not.toHaveBeenCalled();
    test.router.dispose();
});

it('retains focus on the chosen option while applying and ignores repeated activation', async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
        finish = resolve;
    });
    const test = setup(undefined, undefined, undefined, () => pending);
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    const option = await screen.findByRole('button', { name: 'Swap for Fresh pears' });
    option.focus();
    fireEvent.click(option);
    await waitFor(() => expect(test.action).toHaveBeenCalledOnce());
    expect(option).toHaveFocus();
    expect(option).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(option);
    expect(test.action).toHaveBeenCalledOnce();
    await act(async () => {
        finish({ success: true });
        await pending;
    });
    expect(addToast).toHaveBeenCalledExactlyOnceWith('Item replaced. Your cart has been refreshed.', 'success');
    test.router.dispose();
});
it('refreshes after a rejected mutation without automatically repeating its write', async () => {
    const test = setup(undefined, undefined, undefined, () => ({ success: false, code: 'CART_SUBSTITUTION_STALE' }));
    fireEvent.click(screen.getByRole('button', { name: /for Apples$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Swap for Fresh pears' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(test.loader.mock.calls.length).toBeGreaterThan(1));
    expect(test.action).toHaveBeenCalledOnce();
    test.router.dispose();
});
