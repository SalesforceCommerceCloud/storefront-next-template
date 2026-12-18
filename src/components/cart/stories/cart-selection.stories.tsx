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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import cartFulfillmentEnUS from '@/lib/cart/locales/en-US.json';
import BasketProvider from '@/providers/basket';
import CartSelection, { type CartSelectionProps } from '../cart-selection';
import { createSelectionCartFixture } from '../__mocks__/selection-cart';

const fixture = createSelectionCartFixture();
const { t } = getTranslation();

function SelectionFixture({ enabled, pending, basket }: Omit<CartSelectionProps, 'children'>) {
    return (
        <BasketProvider basket={basket}>
            <main className="mx-auto max-w-2xl space-y-4 p-6">
                <h1 className="text-2xl font-semibold">Select basket items</h1>
                <CartSelection enabled={enabled} basket={basket} pending={pending}>
                    {(checkbox) => (
                        <ul className="space-y-3">
                            {basket.productItems?.map((item) => (
                                <li key={item.itemId} className="flex items-center gap-3 rounded-lg border p-4">
                                    {item.itemId ? checkbox(item.itemId) : null}
                                    <span>{item.productName}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </CartSelection>
            </main>
        </BasketProvider>
    );
}

const meta = {
    title: 'Cart/Cart Selection',
    component: CartSelection,
    tags: ['autodocs', 'interaction'],
    args: { enabled: true, basket: fixture.basket, children: () => null },
    render: ({ enabled, pending, basket }) => <SelectionFixture enabled={enabled} pending={pending} basket={basket} />,
    parameters: {
        layout: 'fullscreen',
        snapshot: false,
        docs: {
            description: {
                component:
                    'Real cart selection, removal readiness and pending states using a props fixture and the host router. Native removal, readback and pricing are qualified separately by cart action and integration tests.',
            },
        },
    },
} satisfies Meta<typeof CartSelection>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SelectAndCancel: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(await canvas.findByRole('button', { name: cartFulfillmentEnUS.selection.select }));
        const milk = canvas.getByRole('checkbox', { name: t('cart:selection.item', { name: 'Milk' }) });
        await userEvent.click(milk);
        await expect(milk).toBeChecked();
        await expect(canvas.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all })).toHaveAttribute(
            'aria-checked',
            'mixed'
        );
        await userEvent.click(canvas.getByRole('button', { name: cartFulfillmentEnUS.selection.cancel }));
        await expect(canvas.queryByRole('checkbox')).toBeNull();
    },
};

export const SelectedRemovalReady: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(await canvas.findByRole('button', { name: cartFulfillmentEnUS.selection.select }));
        await userEvent.click(canvas.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
        await expect(canvas.getByRole('status')).toHaveTextContent(t('cart:selection.count', { count: 3 }));
        await userEvent.click(canvas.getByRole('checkbox', { name: t('cart:selection.item', { name: 'Milk' }) }));
        await userEvent.click(canvas.getByRole('checkbox', { name: t('cart:selection.item', { name: 'Apples' }) }));
        await expect(canvas.getByRole('status')).toHaveTextContent(t('cart:selection.count', { count: 1 }));
        await expect(canvas.getByRole('checkbox', { name: t('cart:selection.item', { name: 'Bread' }) })).toBeChecked();
        await expect(canvas.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all })).toHaveAttribute(
            'aria-checked',
            'mixed'
        );
        await expect(canvas.getByRole('button', { name: cartFulfillmentEnUS.selection.remove })).toBeEnabled();
    },
};

export const NativeEditPending: Story = {
    args: { pending: true },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(await canvas.findByRole('button', { name: cartFulfillmentEnUS.selection.select })).toBeDisabled();
    },
};
