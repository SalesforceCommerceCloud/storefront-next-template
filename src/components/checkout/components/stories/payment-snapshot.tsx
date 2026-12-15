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
import { vi, expect, test, describe, afterEach } from 'vitest';

type MockFormProps = React.PropsWithChildren<Record<string, unknown>>;
type MockLinkProps = React.PropsWithChildren<{ to?: string; href?: string; [key: string]: unknown }>;

const fetcherMock = {
    data: null,
    state: 'idle',

    submit: () => {},
    Form: (props: MockFormProps) => <form {...props}>{props.children}</form>,
};

vi.mock('react-router', () => ({
    href: (path: string) => path,
    createContext: vi.fn().mockImplementation(() => ({})),
    createCookie: (name: string) => ({ name, parse: () => null, serialize: () => '' }),
    useFetcher: () => fetcherMock,
    useFetchers: () => [],

    useNavigate: () => () => {},
    useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'test' }),
    useNavigation: () => ({
        state: 'idle',
        location: { pathname: '/', search: '', hash: '', state: null, key: 'test' },
    }),
    useSearchParams: () => [new URLSearchParams(), vi.fn()],
    Link: (props: MockLinkProps) => {
        const { to, href, children, ...rest } = props ?? {};
        return (
            <a href={to ?? href} {...rest}>
                {children}
            </a>
        );
    },
}));
vi.mock('@/components/toast', () => ({
    useToast: () => ({
        addToast: () => {},
    }),
}));
vi.mock('@/providers/basket', async () => {
    const { createContext, useContext } = await import('react');
    type Basket = import('@/scapi').ShopperBasketsV2.schemas['Basket'];
    const BasketContext = createContext<Basket | undefined>(undefined);
    return {
        default: ({ basket, children }: React.PropsWithChildren<{ basket?: Basket }>) => (
            <BasketContext.Provider value={basket}>{children}</BasketContext.Provider>
        ),
        useBasket: () => useContext(BasketContext),
    };
});

vi.mock('@/hooks/checkout/use-customer-profile', async () => {
    const { useContext } = await import('react');
    const { CheckoutContext } = await import('@/components/checkout/utils/checkout-context-types');
    return { useCustomerProfile: () => useContext(CheckoutContext)?.customerProfile };
});

import { composeStories } from '@storybook/react-vite';

import * as PaymentStories from './payment.stories';
import Payment from '../payment';
import BasketProvider from '@/providers/basket';
import { checkoutWithOneItem } from '@/components/__mocks__';
import { render, cleanup, screen } from '@testing-library/react';

const composed = composeStories(PaymentStories);

afterEach(() => {
    cleanup();
});

describe('Payment stories snapshot', () => {
    for (const [storyName, Story] of Object.entries(composed)) {
        test(`${storyName} story renders and matches snapshot`, () => {
            const { container } = render(<Story />);
            expect(container.firstChild).toMatchSnapshot();
        });
    }
});

test.each(['missing', 'incomplete'] as const)('requires explicit billing for %s address', (kind) => {
    const basket = {
        ...checkoutWithOneItem.cart,
        shipments: checkoutWithOneItem.cart.shipments?.map((shipment) => ({
            ...shipment,
            shippingAddress: kind === 'missing' ? undefined : { ...shipment.shippingAddress, postalCode: '' },
        })),
    };
    render(
        <BasketProvider basket={basket}>
            <Payment isEditing onSubmit={() => {}} onEdit={() => {}} />
        </BasketProvider>
    );
    expect(screen.getByRole('checkbox', { name: /Use a different billing address/i })).toBeChecked();
    expect(screen.getByLabelText(/Address Line 1/i)).toBeVisible();
});
