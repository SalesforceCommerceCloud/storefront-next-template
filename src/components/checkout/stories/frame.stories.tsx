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
import { expect, within } from 'storybook/test';
import { CheckoutActions, CheckoutColumns, CheckoutMain, CheckoutSidebar } from '../frame';
import { checkoutStrictA11yParameters } from '@/components/checkout/storybook/checkout-strict-a11y-parameters';

function Panel({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <section aria-label={title} className="rounded-ui border border-border-subtle p-4">
            <h2 className="text-base font-semibold">{title}</h2>
            {children}
        </section>
    );
}

const meta: Meta<typeof CheckoutColumns> = {
    title: 'Checkout/Frame',
    component: CheckoutColumns,
    subcomponents: { CheckoutMain, CheckoutSidebar, CheckoutActions },
    tags: ['autodocs', 'interaction'],
    parameters: {
        ...checkoutStrictA11yParameters,
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Checkout page columns: the main steps, the order summary sidebar (hidden on small screens) and the actions row. The layout holds no data; callers place their own content in each region.',
            },
        },
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    render: () => (
        <CheckoutColumns>
            <CheckoutMain>
                <Panel title="Contact information" />
                <Panel title="Shipping address" />
                <Panel title="Payment" />
            </CheckoutMain>
            <CheckoutSidebar>
                <Panel title="Order summary" />
            </CheckoutSidebar>
            <CheckoutActions>
                <button type="button" className="rounded-ui bg-primary px-4 py-2 text-primary-foreground">
                    Place order
                </button>
            </CheckoutActions>
        </CheckoutColumns>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('region', { name: 'Payment' })).toBeInTheDocument();
        await expect(canvas.getByTestId('checkout-order-summary-sidebar')).toBeInTheDocument();
        await expect(canvas.getByRole('button', { name: 'Place order' })).toBeInTheDocument();
    },
};
