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
import { EditorialHero } from '../index';

const tilePlaceholder = { url: 'https://placehold.co/600x500', focalPoint: { x: 0.5, y: 0.5 } };

const bakeryHero = {
    backgroundColor: '#3d1f0a',
    headline: 'Freshly baked, every day.',
    description: 'Sourdough, pastries, cakes and more — baked in-store from scratch each morning.',
    notice: 'Order by 2 pm for same-day baking.',
    primaryCtaLabel: 'Shop bakery',
    primaryCtaHref: '/c/bakery',
    secondaryCtaLabel: 'Browse celebration cakes',
    secondaryCtaHref: '/c/bakery-cakes',
    imageSrc: { url: 'https://placehold.co/1200x1000', focalPoint: { x: 0.5, y: 0.5 } },
    imageAlt: 'Artisan loaves and pastries arranged on dark slate',
    tile1Image: tilePlaceholder,
    tile1Label: 'Bread & rolls',
    tile1Href: '/c/bakery-bread',
    tile2Image: tilePlaceholder,
    tile2Label: 'Pastries',
    tile2Href: '/c/bakery-pastries',
    tile3Image: tilePlaceholder,
    tile3Label: 'Cakes',
    tile3Href: '/c/bakery-cakes',
    tile4Image: tilePlaceholder,
    tile4Label: 'Bagels & wraps',
    tile4Href: '/c/bakery-bagels',
};

const meta: Meta<typeof EditorialHero> = {
    title: 'Content/Marketing/Editorial Hero',
    component: EditorialHero,
    tags: ['autodocs'],
    parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof EditorialHero>;

export const AllProps: Story = {
    args: bakeryHero,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
        await expect(canvas.getByRole('heading', { level: 2 })).toBeInTheDocument();
    },
};

export const MinimalProps: Story = {
    args: {
        headline: 'Freshly baked, every day.',
        imageSrc: { url: 'https://placehold.co/1200x1000', focalPoint: { x: 0.5, y: 0.5 } },
        primaryCtaLabel: 'Shop bakery',
        primaryCtaHref: '/c/bakery',
    },
};

export const HeadlineOnly: Story = {
    args: {
        backgroundColor: '#1a3d1a',
        headline: 'Fresh produce, picked daily.',
        description: 'From farm to shelf in under 24 hours.',
        primaryCtaLabel: 'Shop produce',
        primaryCtaHref: '/c/produce',
    },
};

export const ImageOnly: Story = {
    args: {
        imageSrc: { url: 'https://placehold.co/1200x1000', focalPoint: { x: 0.5, y: 0.5 } },
        imageAlt: 'Fresh produce',
    },
};

export const NoCtas: Story = {
    args: {
        backgroundColor: '#1a3d1a',
        headline: 'Fresh produce, picked daily.',
        description: 'From farm to shelf in under 24 hours.',
        imageSrc: { url: 'https://placehold.co/1200x1000', focalPoint: { x: 0.5, y: 0.5 } },
        imageAlt: 'Fresh produce',
    },
};

export const PartialTiles: Story = {
    args: {
        ...bakeryHero,
        // Tiles 3 and 4 omitted — only 2 fully-configured tiles should render
        tile3Image: undefined,
        tile3Label: undefined,
        tile3Href: undefined,
        tile4Image: undefined,
        tile4Label: undefined,
        tile4Href: undefined,
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const tiles = canvas.getAllByRole('listitem');
        await expect(tiles).toHaveLength(2);
    },
};

export const MobileViewport: Story = {
    args: bakeryHero,
    globals: { viewport: { value: 'iphone', isRotated: false } },
};
