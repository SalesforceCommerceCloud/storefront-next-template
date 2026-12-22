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
import { expect, within } from 'storybook/test';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CheckoutAddressFields, CheckoutContactFields } from '../field-layouts';
import { checkoutStrictA11yParameters } from '@/components/checkout/storybook/checkout-strict-a11y-parameters';

function Field({ id, label, autoComplete }: { id: string; label: string; autoComplete?: string }) {
    return (
        <div className="space-y-1">
            <Label htmlFor={id}>{label}</Label>
            <Input id={id} name={id} autoComplete={autoComplete} />
        </div>
    );
}

const meta: Meta<typeof CheckoutContactFields> = {
    title: 'Checkout/Field Layouts',
    component: CheckoutContactFields,
    subcomponents: { CheckoutAddressFields },
    tags: ['autodocs', 'interaction'],
    parameters: {
        ...checkoutStrictA11yParameters,
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Layouts for the contact and address forms. Callers pass labeled controls for each slot and keep form state, validation and country options; empty optional slots are left out.',
            },
        },
    },
    decorators: [
        (Story) => (
            <div className="max-w-xl">
                <Story />
            </div>
        ),
    ],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const ContactFields: Story = {
    args: {
        firstName: <Field id="firstName" label="First name" autoComplete="given-name" />,
        lastName: <Field id="lastName" label="Last name" autoComplete="family-name" />,
        email: <Field id="email" label="Email" autoComplete="email" />,
        phone: <Field id="phone" label="Phone" autoComplete="tel" />,
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        for (const name of ['First name', 'Last name', 'Email', 'Phone']) {
            await expect(canvas.getByLabelText(name)).toBeInTheDocument();
        }
    },
};

export const ContactEmailOnly: Story = {
    args: { email: <Field id="email" label="Email" autoComplete="email" /> },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelectorAll('input')).toHaveLength(1);
    },
};

export const AddressFields: Story = {
    render: () => (
        <CheckoutAddressFields
            firstName={<Field id="firstName" label="First name" autoComplete="given-name" />}
            lastName={<Field id="lastName" label="Last name" autoComplete="family-name" />}
            street={<Field id="address1" label="Street address" autoComplete="address-line1" />}
            addressLine2={<Field id="address2" label="Apartment, suite, etc." autoComplete="address-line2" />}
            city={<Field id="city" label="City" autoComplete="address-level2" />}
            region={<Field id="stateCode" label="State" autoComplete="address-level1" />}
            postalCode={<Field id="postalCode" label="Postal code" autoComplete="postal-code" />}
            country={<Field id="countryCode" label="Country" autoComplete="country-name" />}
            phone={<Field id="phone" label="Phone" autoComplete="tel" />}
        />
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        for (const name of [
            'Street address',
            'Apartment, suite, etc.',
            'City',
            'State',
            'Postal code',
            'Country',
            'Phone',
        ]) {
            await expect(canvas.getByLabelText(name)).toBeInTheDocument();
        }
    },
};

export const AddressRequiredOnly: Story = {
    render: () => (
        <CheckoutAddressFields
            street={<Field id="address1" label="Street address" autoComplete="address-line1" />}
            city={<Field id="city" label="City" autoComplete="address-level2" />}
            region={<Field id="stateCode" label="State" autoComplete="address-level1" />}
            postalCode={<Field id="postalCode" label="Postal code" autoComplete="postal-code" />}
            country={<Field id="countryCode" label="Country" autoComplete="country-name" />}
        />
    ),
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelectorAll('input')).toHaveLength(5);
    },
};
