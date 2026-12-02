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
import { useEffect } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AddedToCartToast } from '../index';
import { notifyProductAdded, clearAddedToCart } from '@/hooks/added-to-cart-store';

const meta: Meta<typeof AddedToCartToast> = {
    title: 'Commerce/Cart/Added To Cart Toast',
    component: AddedToCartToast,
    tags: ['autodocs'],
    parameters: {
        layout: 'centered',
        docs: {
            description: {
                component:
                    'Lazy-loaded toast that announces a successful add-to-cart. Auto-dismisses after 3 seconds. Uses an ARIA live region for screen reader announcements.',
            },
        },
    },
};

export default meta;
type Story = StoryObj<typeof AddedToCartToast>;

function ToastWrapper({ name, imageUrl }: { name: string; imageUrl: string | null }) {
    useEffect(() => {
        notifyProductAdded({ name, imageUrl });
        return () => clearAddedToCart();
    }, [name, imageUrl]);

    return <AddedToCartToast />;
}

export const WithProduct: Story = {
    render: () => <ToastWrapper name="Blue Sneakers" imageUrl="https://via.placeholder.com/48" />,
};

export const WithoutImage: Story = {
    render: () => <ToastWrapper name="Classic Watch" imageUrl={null} />,
};
