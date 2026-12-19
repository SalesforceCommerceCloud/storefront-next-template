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
import { ShoppingBag } from 'lucide-react';
import TabBar from '../index';
import BasketProvider from '@/providers/basket';
import emptyBasket from '@/components/__mocks__/empty-basket';
import emptyBasketSnapshot from '@/components/__mocks__/empty-basket-snapshot';
import { basketWithOneItem } from '@/components/__mocks__/basket-with-dress';

const threeItemSnapshot = {
    basketId: basketWithOneItem.basketId ?? '',
    totalItemCount: 3,
    uniqueProductCount: 2,
    lastModified: '',
};

const meta: Meta<typeof TabBar> = {
    title: 'Layout/Tab Bar',
    component: TabBar,
    tags: ['autodocs'],
    parameters: {
        layout: 'fullscreen',
        docs: {
            description: {
                component:
                    'Fixed mobile bottom navigation bar. Visible only on viewports smaller than `lg`. Adds bottom padding to the page body equal to its own height.',
            },
        },
    },
};

export default meta;
type Story = StoryObj<typeof TabBar>;

export const Default: Story = {
    render: () => (
        <BasketProvider basket={emptyBasket} snapshot={emptyBasketSnapshot}>
            <TabBar />
        </BasketProvider>
    ),
};

export const WithCartItems: Story = {
    render: () => (
        <BasketProvider basket={basketWithOneItem} snapshot={threeItemSnapshot}>
            <TabBar />
        </BasketProvider>
    ),
};

export const CustomItems: Story = {
    render: () => (
        <BasketProvider basket={emptyBasket} snapshot={emptyBasketSnapshot}>
            <TabBar
                items={[
                    { id: 'shop', label: 'Shop', to: '/shop', icon: <ShoppingBag className="size-5" /> },
                    { id: 'search', label: 'Search', to: '/search', icon: <ShoppingBag className="size-5" /> },
                ]}
            />
        </BasketProvider>
    ),
};
