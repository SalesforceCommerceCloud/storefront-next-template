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
import type { ReactNode } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import CheckoutDeliveryOption from '../delivery-option';
import { checkoutStrictA11yParameters } from '@/components/checkout/storybook/checkout-strict-a11y-parameters';

function Group({ children }: { children: ReactNode }) {
    return (
        <RadioGroup
            name="shippingMethodId"
            defaultValue="standard"
            aria-label="Delivery method"
            className="flex max-w-md flex-col gap-4">
            {children}
        </RadioGroup>
    );
}

const radio = (id: string, value: string) => <RadioGroupItem value={value} id={id} className="shrink-0" />;

const meta: Meta<typeof CheckoutDeliveryOption> = {
    title: 'Checkout/Delivery Option',
    component: CheckoutDeliveryOption,
    tags: ['autodocs', 'interaction'],
    parameters: {
        ...checkoutStrictA11yParameters,
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Selectable delivery card. The caller supplies a labeled radio control and the already-formatted price; the card only lays them out. When a description is given, it becomes the visible title and the method name moves below it.',
            },
        },
    },
    argTypes: {
        name: { control: 'text', description: 'Delivery method name' },
        description: { control: 'text', description: 'Optional visible title, such as a delivery window' },
        price: { control: 'text', description: 'Already-formatted price' },
        controlId: { control: false, table: { disable: true } },
        control: { control: false, table: { disable: true } },
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    args: {
        controlId: 'shipping-standard',
        name: 'Standard',
        price: '$5.99',
        control: radio('shipping-standard', 'standard'),
    },
    render: (args) => (
        <Group>
            <CheckoutDeliveryOption {...args} />
        </Group>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('radio', { name: /Standard/ })).toBeChecked();
    },
};

export const WithDeliveryWindow: Story = {
    args: {
        controlId: 'shipping-standard',
        name: 'Standard',
        description: 'Arrives in 3–5 business days',
        price: 'Free',
        control: radio('shipping-standard', 'standard'),
    },
    render: (args) => (
        <Group>
            <CheckoutDeliveryOption {...args} />
        </Group>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('Arrives in 3–5 business days')).toBeVisible();
        await expect(canvas.getByRole('radio', { name: /Standard/ })).toBeInTheDocument();
    },
};

export const SelectAnotherOption: Story = {
    args: {
        controlId: 'shipping-standard',
        name: 'Standard',
        price: '$5.99',
        control: radio('shipping-standard', 'standard'),
    },
    render: (args) => (
        <Group>
            <CheckoutDeliveryOption {...args} />
            <CheckoutDeliveryOption
                controlId="shipping-express"
                name="Express"
                description="Arrives tomorrow"
                price="$15.99"
                control={radio('shipping-express', 'express')}
            />
        </Group>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByText('Arrives tomorrow'));
        await expect(canvas.getByRole('radio', { name: /Express/ })).toBeChecked();
        await expect(canvas.getByRole('radio', { name: /Standard/ })).not.toBeChecked();
    },
};
