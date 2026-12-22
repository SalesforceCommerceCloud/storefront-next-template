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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import type { BasketActionResponse } from '@/routes/types/action-responses';
import type { ShopperBasketsV2 } from '@/scapi';
import CartSelection from './cart-selection';

const render = (element: ReactElement) =>
    rtlRender(element, { wrapper: ({ children }) => <ConfigProvider config={mockConfig}>{children}</ConfigProvider> });

const state = vi.hoisted(() => ({
    fetcher: {
        state: 'idle' as 'idle' | 'submitting' | 'loading',
        data: undefined as BasketActionResponse | undefined,
        submit: vi.fn(),
    },
    navigation: { state: 'idle' },
    location: { key: 'cart-location', pathname: '/cart', search: '' },
    auth: { authContextVersion: 'initial-context' },
    revalidate: vi.fn(),
    revalidationState: 'idle',
    otherFetchers: [] as { state: string; formMethod: string }[],
    updateBasket: vi.fn(),
    useFetcher: vi.fn(),
    toast: vi.fn(),
}));

vi.mock('@/hooks/use-auth-fetcher', () => ({
    useAuthFetcher: () => {
        state.useFetcher();
        return state.fetcher;
    },
}));
vi.mock('@/providers/basket', () => ({ useBasketUpdater: () => state.updateBasket }));
vi.mock('@/providers/auth', () => ({ useAuth: () => state.auth }));
vi.mock('@/components/toast', () => ({ useToast: () => ({ addToast: state.toast }) }));
vi.mock('react-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router')>()),
    useNavigation: () => state.navigation,
    useLocation: () => state.location,
    useRevalidator: () => ({ revalidate: state.revalidate, state: state.revalidationState }),
    useFetchers: () => state.otherFetchers,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        i18n: { languages: ['en-US'] },
        t: (key: string, values?: { name?: string }) => (values?.name ? `${key}:${values.name}` : key),
    }),
}));

const basket: ShopperBasketsV2.schemas['Basket'] = {
    basketId: 'basket',
    productItems: [{ itemId: 'milk', productId: 'oat-milk', productName: 'Milk', quantity: 2 }],
};

function view(current = basket, enabled = true, pending = false, onSettled?: () => void) {
    return (
        <CartSelection enabled={enabled} basket={current} pending={pending} onSettled={onSettled}>
            {(checkbox) => (
                <div>
                    {checkbox('milk')}
                    <span>Milk</span>
                </div>
            )}
        </CartSelection>
    );
}

function clickRemove(button = screen.getByRole('button', { name: 'selection.remove' })) {
    fireEvent.click(button);
    const confirm = screen.queryByRole('button', { name: 'selection.confirmAction' });
    if (confirm) fireEvent.click(confirm);
}

function selectMilk() {
    fireEvent.click(screen.getByRole('button', { name: 'selection.select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'selection.item:Milk' }));
}

describe('cart selection lifecycle', () => {
    it('asks for confirmation and keeps selection and focus when cancelled', async () => {
        render(view());
        selectMilk();
        const trigger = screen.getByRole('button', { name: 'selection.remove' });
        fireEvent.click(trigger);
        expect(screen.getByRole('alertdialog')).toBeInTheDocument();
        expect(state.fetcher.submit).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'selection.confirmCancel' }));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
        await waitFor(() => expect(trigger).toHaveFocus());
    });
    it('does not submit a selection that disappeared while confirmation was open', () => {
        const { rerender } = render(view());
        selectMilk();
        fireEvent.click(screen.getByRole('button', { name: 'selection.remove' }));
        rerender(view({ ...basket, productItems: [{ itemId: 'bread', productName: 'Bread' }] }));
        expect(screen.getByRole('button', { name: 'selection.confirmAction' })).toBeDisabled();
        expect(state.fetcher.submit).not.toHaveBeenCalled();
    });
    beforeEach(() => {
        vi.clearAllMocks();
        state.fetcher.submit.mockReset();
        state.fetcher.state = 'idle';
        state.fetcher.data = undefined;
        state.navigation.state = 'idle';
        state.location = { key: 'cart-location', pathname: '/cart', search: '' };
        state.auth.authContextVersion = 'initial-context';
        state.revalidationState = 'idle';
        state.otherFetchers = [];
        state.revalidate.mockResolvedValue(undefined);
    });

    it('excludes unavailable rows from select all and the submitted bulk removal', () => {
        const twoLines = {
            ...basket,
            productItems: [...(basket.productItems ?? []), { itemId: 'bread', productName: 'Bread' }],
        };
        render(
            <CartSelection enabled basket={twoLines} excludedItemIds={new Set(['bread'])}>
                {(checkbox) => (
                    <div>
                        {checkbox('milk')}
                        {checkbox('bread')}
                    </div>
                )}
            </CartSelection>
        );
        fireEvent.click(screen.getByRole('button', { name: 'selection.select' }));
        expect(screen.queryByRole('checkbox', { name: 'selection.item:Bread' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', { name: 'selection.all' }));
        clickRemove();
        const [form] = state.fetcher.submit.mock.calls[0];
        expect([...form.entries()]).toEqual([['itemId', 'milk']]);
    });

    it('excludes automatic gifts while selecting purchased and shopper-selected bonus items', () => {
        const current = {
            ...basket,
            productItems: [
                ...(basket.productItems ?? []),
                { itemId: 'auto', productName: 'Automatic gift', bonusProductLineItem: true },
                {
                    itemId: 'choice',
                    productName: 'Chosen gift',
                    bonusProductLineItem: true,
                    bonusDiscountLineItemId: 'choice-discount',
                },
            ],
            bonusDiscountLineItems: [{ id: 'choice-discount', bonusProducts: [{ productId: 'chosen' }] }],
        };
        render(
            <CartSelection enabled basket={current}>
                {(checkbox) => (
                    <div>
                        {checkbox('milk')}
                        {checkbox('auto')}
                        {checkbox('choice')}
                    </div>
                )}
            </CartSelection>
        );
        fireEvent.click(screen.getByRole('button', { name: 'selection.select' }));
        expect(screen.queryByRole('checkbox', { name: 'selection.item:Automatic gift' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', { name: 'selection.all' }));
        clickRemove();
        const [form] = state.fetcher.submit.mock.calls[0];
        expect([...form.entries()]).toEqual([
            ['itemId', 'milk'],
            ['itemId', 'choice'],
        ]);
    });

    it('leaves disabled storefronts free of selection hooks and controls', () => {
        render(view(basket, false));
        expect(screen.getByText('Milk')).toBeVisible();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
        expect(state.useFetcher).not.toHaveBeenCalled();
    });

    it('updates a checkbox with the same basket reference and clears on cancel', () => {
        render(view());
        selectMilk();
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
        fireEvent.click(screen.getByRole('button', { name: 'selection.cancel' }));
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'selection.select' }));
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).not.toBeChecked();
    });

    it('retains selection and blocks bulk removal during a queued native edit', () => {
        const { rerender } = render(view());
        selectMilk();
        rerender(view(basket, true, true));
        const remove = screen.getByRole('button', { name: 'selection.remove' });
        expect(remove).toBeDisabled();
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
        clickRemove(remove);
        expect(state.fetcher.submit).not.toHaveBeenCalled();
        rerender(view(basket, true, false));
        expect(remove).toBeEnabled();
        clickRemove(remove);
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
    });

    it('sends only selected item IDs once and exits on native success', () => {
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
        const [form, options] = state.fetcher.submit.mock.calls[0];
        expect([...form.entries()]).toEqual([['itemId', 'milk']]);
        expect(options).toMatchObject({ method: 'POST', action: '/action/cart-items-remove' });
        state.fetcher.state = 'submitting';
        rerender(view());
        state.fetcher.state = 'idle';
        state.fetcher.data = { success: true, basket: { ...basket, productItems: [] } };
        rerender(view());
        expect(state.updateBasket).toHaveBeenCalledWith(state.fetcher.data.basket);
        expect(state.toast).not.toHaveBeenCalled();
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('retains failed selection and waits for a refreshed basket before retry', async () => {
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.state = 'submitting';
        rerender(view());
        state.fetcher.state = 'idle';
        state.fetcher.data = { success: false };
        rerender(view());
        expect(state.revalidate).toHaveBeenCalledOnce();
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
        state.revalidationState = 'loading';
        const refreshedBasket = { ...basket };
        rerender(view(refreshedBasket));
        await waitFor(() => expect(state.revalidate).toHaveBeenCalledOnce());
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        state.revalidationState = 'idle';
        rerender(view(refreshedBasket));
        await waitFor(() => expect(screen.getByRole('button', { name: 'selection.remove' })).toBeEnabled());
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
    });

    it('handles an immediate success without an observed non-idle fetcher state', () => {
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: true, basket: { ...basket, productItems: [] } };
        rerender(view());
        expect(state.updateBasket).toHaveBeenCalledExactlyOnceWith(state.fetcher.data.basket);
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        rerender(view());
        expect(state.updateBasket).toHaveBeenCalledOnce();
    });

    it('handles an immediate conflict once and waits for readback instead of replaying the write', () => {
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: false, error: { code: 'CONFLICT', message: 'Result changed' } };
        rerender(view());
        expect(state.revalidate).toHaveBeenCalledOnce();
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        rerender(view());
        expect(state.revalidate).toHaveBeenCalledOnce();
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
        expect(state.updateBasket).not.toHaveBeenCalled();
    });

    it('requires completed readback, idle revalidation and a new basket before unlocking', async () => {
        let completeReadback: () => void = () => undefined;
        state.revalidate.mockReturnValue(
            new Promise<void>((resolve) => {
                completeReadback = resolve;
            })
        );
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: false };
        rerender(view());
        const refreshedBasket = { ...basket };
        rerender(view(refreshedBasket));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        state.revalidationState = 'loading';
        await act(() => Promise.resolve(completeReadback()));
        rerender(view(refreshedBasket));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        state.revalidationState = 'idle';
        rerender(view(refreshedBasket));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeEnabled();
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
    });

    it('keeps failed readback blocked until a manual refresh completes with a new basket', async () => {
        state.revalidate.mockRejectedValueOnce(new Error('Readback failed'));
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: false };
        rerender(view());
        await act(() => Promise.resolve());
        const refreshedBasket = { ...basket };
        rerender(view(refreshedBasket));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'selection.refresh' }));
        await act(() => Promise.resolve());
        rerender(view({ ...basket }));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeEnabled();
        expect(state.revalidate).toHaveBeenCalledTimes(2);
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
    });

    it('does not let an older context readback unlock a newer failed submission', async () => {
        let finishOldReadback: () => void = () => undefined;
        state.revalidate.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                finishOldReadback = resolve;
            })
        );
        state.revalidate.mockReturnValueOnce(new Promise<void>(() => undefined));
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: false };
        rerender(view());
        state.auth.authContextVersion = 'next-context';
        rerender(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: false };
        rerender(view());
        rerender(view({ ...basket }));
        await act(() => Promise.resolve(finishOldReadback()));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        expect(state.revalidate).toHaveBeenCalledTimes(2);
        expect(state.fetcher.submit).toHaveBeenCalledTimes(2);
    });

    it('ignores an older refresh completion when a newer refresh is still pending', async () => {
        let finishFirst: () => void = () => undefined;
        let finishSecond: () => void = () => undefined;
        state.revalidate.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                finishFirst = resolve;
            })
        );
        state.revalidate.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                finishSecond = resolve;
            })
        );
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: false };
        rerender(view());
        fireEvent.click(screen.getByRole('button', { name: 'selection.refresh' }));
        rerender(view({ ...basket }));
        await act(() => Promise.resolve(finishFirst()));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        await act(() => Promise.resolve(finishSecond()));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeEnabled();
        expect(state.revalidate).toHaveBeenCalledTimes(2);
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
    });

    it('ignores cached fetcher data and prevents a second click before observing the submission', () => {
        state.fetcher.data = { success: true, basket: { ...basket, productItems: [] } };
        const { rerender } = render(view());
        selectMilk();
        const remove = screen.getByRole('button', { name: 'selection.remove' });
        clickRemove(remove);
        clickRemove(remove);
        rerender(view());
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
        expect(state.updateBasket).not.toHaveBeenCalled();
        expect(remove).toBeDisabled();
        state.fetcher.data = { success: true, basket: { ...basket, productItems: [] } };
        rerender(view());
        expect(state.updateBasket).toHaveBeenCalledOnce();
    });

    it.each(['reject', 'throw'])('treats a submit %s as uncertain and refreshes before retry', async (failure) => {
        if (failure === 'throw') {
            state.fetcher.submit.mockImplementation(() => {
                throw new Error('Submission interrupted');
            });
        } else {
            state.fetcher.submit.mockRejectedValue(new Error('Submission interrupted'));
        }
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        await waitFor(() => expect(state.revalidate).toHaveBeenCalledOnce());
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        rerender(view());
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        rerender(view({ ...basket }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'selection.remove' })).toBeEnabled());
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
        expect(state.updateBasket).not.toHaveBeenCalled();
    });

    it('refuses a successful response for another basket and refreshes without publishing', () => {
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        state.fetcher.data = { success: true, basket: { basketId: 'foreign', productItems: [] } };
        rerender(view());
        expect(state.revalidate).toHaveBeenCalledOnce();
        expect(state.updateBasket).not.toHaveBeenCalled();
        expect(screen.getByRole('checkbox', { name: 'selection.item:Milk' })).toBeChecked();
    });

    it('requires a post-failure basket after loader data changes during a rejected submit', async () => {
        let reject: (error: Error) => void = () => undefined;
        state.fetcher.submit.mockReturnValue(
            new Promise((_, rejectPromise) => {
                reject = rejectPromise;
            })
        );
        const { rerender } = render(view());
        selectMilk();
        clickRemove();
        const duringSubmission = { ...basket };
        rerender(view(duringSubmission));
        await act(() => Promise.resolve(reject(new Error('Connection lost'))));
        rerender(view(duringSubmission));
        expect(state.revalidate).toHaveBeenCalledOnce();
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        rerender(view({ ...basket }));
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeEnabled();
        expect(state.fetcher.submit).toHaveBeenCalledOnce();
    });

    it.each(['basket', 'auth', 'location'])('ignores late responses after the %s owner changes', async (change) => {
        const onSettled = vi.fn();
        let reject: (error: Error) => void = () => undefined;
        state.fetcher.submit.mockReturnValue(
            new Promise((_, rejectPromise) => {
                reject = rejectPromise;
            })
        );
        const { rerender } = render(view(basket, true, false, onSettled));
        selectMilk();
        clickRemove();
        const current = change === 'basket' ? { ...basket, basketId: 'next-basket' } : basket;
        if (change === 'auth') state.auth.authContextVersion = 'next-context';
        if (change === 'location') state.location = { key: 'next-location', pathname: '/checkout', search: '' };
        rerender(view(current, true, false, onSettled));
        expect(onSettled).toHaveBeenCalled();
        state.fetcher.data = { success: true, basket: { ...basket, productItems: [] } };
        rerender(view(current, true, false, onSettled));
        await act(() => Promise.resolve(reject(new Error('Late old submission rejection'))));
        expect(state.updateBasket).not.toHaveBeenCalled();
        expect(state.revalidate).not.toHaveBeenCalled();
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('prevents bulk removal while another amount mutation is pending', () => {
        const { rerender } = render(view());
        selectMilk();
        state.otherFetchers = [{ state: 'submitting', formMethod: 'PATCH' }];
        rerender(view());
        expect(screen.getByRole('button', { name: 'selection.remove' })).toBeDisabled();
        expect(state.fetcher.submit).not.toHaveBeenCalled();
    });

    it('exits when navigation starts', () => {
        const onSettled = vi.fn();
        const { rerender } = render(view(basket, true, false, onSettled));
        selectMilk();
        state.navigation.state = 'loading';
        rerender(view(basket, true, false, onSettled));
        expect(onSettled).toHaveBeenCalled();
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('exits when the basket becomes empty', () => {
        const { rerender } = render(view());
        selectMilk();
        rerender(view({ ...basket, productItems: [] }));
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'selection.select' })).toBeDisabled();
    });
});
